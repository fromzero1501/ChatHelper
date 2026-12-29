/**
 * Legacy desktop directory migrations and recovery checks.
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import { getConfigDir, loadConfig, writeConfigField } from '@openchatlab/config'
import { copyDirMerge, writeMigrationLog } from '../utils/pathUtils'
import {
  getChatHelperPaths,
  ensureDir,
  getDefaultUserDataDir,
  getElectronLegacyDataDir,
  getLogsDir,
  getSystemDataDir,
  getUserDataDir,
  setCachedUserDataDir,
} from './locations'
import {
  canonicalizePath,
  containsSymlink,
  isPathSameOrInside,
  pathsOverlap,
  validateChatHelperUserDataDir,
} from './chathelper-guard'
import { readStorageConfig } from './storage-config'

// ==================== Electron 旧目录结构 → 新目录结构迁移 ====================

const SYSTEM_SUBDIRS = ['ai', 'settings', 'cache', 'logs', 'nlp']

function isIsolatedConfigRoot(paths = getChatHelperPaths()): boolean {
  const actual = canonicalizePath(getConfigDir())
  const expected = canonicalizePath(paths.configRoot)
  return Boolean(actual && expected && actual === expected)
}

/**
 * Only ChatHelper's own Electron userData/data tree may be migrated. Storage
 * custom paths outside it are left untouched; original ChatLab data is never
 * read, migrated or deleted.
 */
function resolveSafeOldElectronDataDir(): string | null {
  const paths = getChatHelperPaths()
  const oldDataDir = resolveOldElectronDataDir()
  const legacyRoot = path.join(paths.electronUserDataDir, 'data')
  const canonicalOld = canonicalizePath(oldDataDir)
  const canonicalLegacyRoot = canonicalizePath(legacyRoot)
  if (!canonicalOld || !canonicalLegacyRoot || !isPathSameOrInside(canonicalOld, canonicalLegacyRoot)) return null
  if (!fs.existsSync(oldDataDir)) return null
  if (paths.originalChatLabRoots.some((root) => pathsOverlap(oldDataDir, root))) return null
  if (pathsOverlap(oldDataDir, paths.systemRoot) || pathsOverlap(oldDataDir, paths.tempRoot)) return null
  return path.resolve(oldDataDir)
}

/**
 * 检测是否需要从 Electron 旧目录结构迁移到新的双根目录结构
 *
 * 判断条件：
 * - 旧 Electron 数据路径存在数据库文件
 * - 且当前 user_data_dir 没有指向旧 Electron 路径（即数据库还未被纳入）
 *
 * 注意：不能仅靠 user_data_dir 是否存在来判断；默认数据目录已迁到 ~/.chathelper/data。
 */
export function needsUnifiedDirMigration(): boolean {
  if (!isIsolatedConfigRoot()) return false
  const config = loadConfig()
  if (config.data.electron_migration_done) return false

  const oldDataDir = resolveSafeOldElectronDataDir()
  if (!oldDataDir) return false
  const oldDbDir = path.join(oldDataDir, 'databases')
  if (!fs.existsSync(oldDbDir)) return false

  const hasDb = fs.readdirSync(oldDbDir).some((f) => f.endsWith('.db'))
  if (!hasDb) return false

  const currentUserDataDir = config.data.user_data_dir || getDefaultUserDataDir()
  if (path.resolve(currentUserDataDir) === path.resolve(oldDataDir)) return false
  if (config.data.user_data_dir && !validateChatHelperUserDataDir(config.data.user_data_dir, getChatHelperPaths()).ok) {
    return false
  }

  return true
}

/**
 * 解析 Electron 旧数据目录（考虑 storage.json 自定义路径）
 */
function resolveOldElectronDataDir(): string {
  const storageConfig = readStorageConfig()
  if (storageConfig.dataDir && path.isAbsolute(storageConfig.dataDir)) {
    return storageConfig.dataDir
  }
  return getElectronLegacyDataDir()
}

/**
 * 执行从 Electron 旧目录结构到新双根目录结构的迁移
 *
 * 迁移步骤：
 * 1. 创建 ~/.chathelper/ 目录
 * 2. 如果当前 user_data_dir 下有数据库，合并到旧 Electron 路径
 * 3. 将旧数据路径写入 config.toml [data] user_data_dir
 * 4. 复制系统数据到 ~/.chathelper/（合并，不覆盖已有）
 * 5. 验证复制成功
 * 6. 删除旧路径下的系统数据
 * 7. 留 MOVED.txt 说明文件
 */
export function migrateToUnifiedDirs(): { success: boolean; error?: string } {
  const paths = getChatHelperPaths()
  if (!isIsolatedConfigRoot(paths)) {
    return { success: false, error: 'Refusing unified migration: config root is not the ChatHelper isolated root' }
  }
  const oldDataDir = resolveSafeOldElectronDataDir()
  if (!oldDataDir) {
    return { success: false, error: 'Refusing unified migration: Electron data directory is not owned by ChatHelper' }
  }
  if (containsSymlink(oldDataDir)) {
    return { success: false, error: 'Refusing unified migration: Electron data directory contains symbolic links' }
  }
  const systemDir = getSystemDataDir()
  if (canonicalizePath(systemDir) !== canonicalizePath(paths.systemRoot)) {
    return { success: false, error: 'Refusing unified migration: system directory is not the ChatHelper root' }
  }

  console.log(`[Migration] Starting unified dir migration: ${oldDataDir} → ${systemDir}`)

  try {
    // Step 1: 创建系统目录
    ensureDir(systemDir)

    // Step 2: 如果当前 user_data_dir 指向了别处（如 CLI 写入的默认路径），
    // 且那里有数据库，先合并到旧 Electron 路径
    const config = loadConfig()
    const prevUserDataDir = config.data.user_data_dir
    if (prevUserDataDir && path.resolve(prevUserDataDir) !== path.resolve(oldDataDir)) {
      const prevCheck = validateChatHelperUserDataDir(prevUserDataDir, paths)
      if (!prevCheck.ok) {
        const message = `Refusing unified migration because configured data directory is unsafe: ${prevCheck.reason}`
        writeMigrationLog(getLogsDir(), message, ensureDir)
        return { success: false, error: message }
      }
      const prevDbDir = path.join(prevUserDataDir, 'databases')
      const oldDbDir = path.join(oldDataDir, 'databases')
      if (fs.existsSync(prevDbDir)) {
        if (containsSymlink(prevDbDir)) {
          const message = 'Refusing unified migration because the configured databases directory contains symbolic links'
          writeMigrationLog(getLogsDir(), message, ensureDir)
          return { success: false, error: message }
        }
        const dbFiles = fs.readdirSync(prevDbDir).filter((f) => f.endsWith('.db'))
        if (dbFiles.length > 0) {
          ensureDir(oldDbDir)
          const result = copyDirMerge(prevDbDir, oldDbDir, ensureDir)
          console.log(
            `[Migration] Merged ${result.copied} databases from ${prevDbDir} to ${oldDbDir} (skipped ${result.skipped})`
          )
        }
      }
    }

    // Step 3: 写入 config.toml（数据库保留在旧 Electron 路径）
    writeConfigField('data', 'user_data_dir', oldDataDir)
    setCachedUserDataDir(oldDataDir)

    // 如果 storage.json 有自定义 dataDir，也记录日志
    const storageConfig = readStorageConfig()
    if (storageConfig.dataDir) {
      console.log(`[Migration] Migrated storage.json custom path: ${storageConfig.dataDir}`)
    }

    // Step 4: 复制系统数据（合并，不覆盖 ~/.chathelper/ 下已有的文件）
    const movedDirs: string[] = []
    const failedDirs: string[] = []

    for (const subDir of SYSTEM_SUBDIRS) {
      const srcDir = path.join(oldDataDir, subDir)
      const destDir = path.join(systemDir, subDir)

      if (!fs.existsSync(srcDir)) continue

      try {
        ensureDir(destDir)
        const mergeResult = copyDirMerge(srcDir, destDir, ensureDir)

        if (mergeResult.copied > 0 || mergeResult.skipped > 0) {
          movedDirs.push(subDir)
          console.log(`[Migration] ${subDir}: copied ${mergeResult.copied}, skipped ${mergeResult.skipped}`)
        }
      } catch (err) {
        console.error(`[Migration] Failed to copy ${subDir}:`, err)
        failedDirs.push(subDir)
      }
    }

    // Step 5: 删除旧路径下的系统数据（仅成功复制的目录）
    for (const subDir of movedDirs) {
      const srcDir = path.join(oldDataDir, subDir)
      try {
        fs.rmSync(srcDir, { recursive: true, force: true })
      } catch (err) {
        console.warn(`[Migration] Failed to remove old ${subDir}:`, err)
      }
    }

    // Step 6: 留说明文件
    const movedTxt = [
      `ChatHelper Data Migration - ${new Date().toISOString()}`,
      '',
      'System data has been moved to: ' + systemDir,
      'User data (databases) remains in this directory.',
      '',
      `Moved directories: ${movedDirs.join(', ') || 'none'}`,
      `Failed directories: ${failedDirs.join(', ') || 'none'}`,
    ].join('\n')
    fs.writeFileSync(path.join(oldDataDir, 'MOVED.txt'), movedTxt, 'utf-8')

    const summary = `Unified dir migration: ${movedDirs.length} dirs moved, ${failedDirs.length} failed`
    writeMigrationLog(getLogsDir(), summary, ensureDir)
    console.log(`[Migration] ${summary}`)

    if (failedDirs.length === 0) {
      writeConfigField('data', 'electron_migration_done', true)
    }

    return { success: failedDirs.length === 0 }
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error)
    console.error('[Migration] Unified dir migration failed:', errorMsg)
    try {
      writeMigrationLog(getLogsDir(), `Unified dir migration failed: ${errorMsg}`, ensureDir)
    } catch {
      // 日志写入失败时忽略
    }
    return { success: false, error: errorMsg }
  }
}

/**
 * Verify that the configured user_data_dir actually has database files.
 * If the configured dir is empty but the old Electron path has databases,
 * auto-correct config.toml to point to the old path.
 *
 * This acts as a safety net in case migration was skipped or config was overwritten.
 */
export function verifyDataPath(): void {
  const paths = getChatHelperPaths()
  if (!isIsolatedConfigRoot(paths)) return
  const currentDir = getUserDataDir()
  const currentDbDir = path.join(currentDir, 'databases')
  const hasCurrentDbs = fs.existsSync(currentDbDir) && fs.readdirSync(currentDbDir).some((f) => f.endsWith('.db'))

  if (hasCurrentDbs) return

  const oldDir = getElectronLegacyDataDir()
  if (path.resolve(currentDir) === path.resolve(oldDir)) return

  const legacyRoot = path.join(paths.electronUserDataDir, 'data')
  const canonicalOld = canonicalizePath(oldDir)
  const canonicalLegacyRoot = canonicalizePath(legacyRoot)
  if (!canonicalOld || !canonicalLegacyRoot || !isPathSameOrInside(canonicalOld, canonicalLegacyRoot)) return
  if (paths.originalChatLabRoots.some((root) => pathsOverlap(oldDir, root))) return
  if (pathsOverlap(oldDir, paths.systemRoot) || pathsOverlap(oldDir, paths.tempRoot)) return

  const oldDbDir = path.join(oldDir, 'databases')
  if (!fs.existsSync(oldDbDir)) return

  const hasOldDbs = fs.readdirSync(oldDbDir).some((f) => f.endsWith('.db'))
  if (!hasOldDbs) return

  console.warn(
    `[Paths] Data path mismatch: configured dir ${currentDir} has no databases, but old path ${oldDir} does. Auto-correcting config.toml.`
  )
  writeConfigField('data', 'user_data_dir', oldDir)
  setCachedUserDataDir(oldDir)
}
