/**
 * Desktop path resolution and directory creation.
 */

import { app } from 'electron'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { getConfigDir, loadConfig, writeConfigField } from '@openchatlab/config'
import { getChatLabTempScopeDir } from '@openchatlab/node-runtime/temp-workspace'
import { ensureMarkerFile } from '../utils/pathUtils'
import {
  CHATHELPER_DATA_DIR_ENV,
  CHATHELPER_SYSTEM_DIR_NAME,
  CHATLAB_TEMP_ROOT_ENV,
  resolveChatHelperPaths,
  type ChatHelperPaths,
} from '../app/identity'
import { canonicalizePath, pathsOverlap, validateChatHelperUserDataDir } from './chathelper-guard'

let _systemDataDir: string | null = null
let _userDataDir: string | null = null

// Shared node-runtime helpers still recognize the historical marker name.
const CHATLAB_MARKER_FILE = '.chatlab'

export function getChatHelperPaths(): ChatHelperPaths {
  let appData: string | undefined
  let documents: string | undefined
  try {
    appData = app.getPath('appData')
  } catch {
    // Pure unit tests and unusual shells may not expose appData; identity defaults apply.
  }
  try {
    documents = app.getPath('documents')
  } catch {
    // Fall back to the home-relative default.
  }
  return resolveChatHelperPaths({ env: process.env, home: os.homedir(), appData, documents, tempDir: os.tmpdir() })
}

function assertIsolatedConfigRoot(paths: ChatHelperPaths): void {
  const actual = canonicalizePath(getConfigDir())
  const expected = canonicalizePath(paths.configRoot)
  if (!actual || !expected || actual !== expected) {
    throw new Error(
      `Refusing to touch ChatHelper config/data: config root ${getConfigDir()} is not the isolated root ${paths.configRoot}`
    )
  }
}

/**
 * 获取系统数据根目录（固定 ~/.chathelper/）
 */
export function getSystemDataDir(): string {
  if (_systemDataDir) return _systemDataDir
  _systemDataDir = path.join(os.homedir(), CHATHELPER_SYSTEM_DIR_NAME)
  return _systemDataDir
}

/**
 * 获取用户数据根目录（可配置）
 *
 * 解析优先级：
 * 1. CHATHELPER_DATA_DIR 环境变量
 * 2. ~/.chathelper/config.toml [data] user_data_dir
 * 3. 平台默认路径（首次使用时写入 config.toml）
 */
export function getUserDataDir(): string {
  if (_userDataDir) return _userDataDir
  const paths = getChatHelperPaths()
  assertIsolatedConfigRoot(paths)

  const envDir = process.env[CHATHELPER_DATA_DIR_ENV]?.trim()
  if (envDir) {
    const check = validateChatHelperUserDataDir(envDir, paths)
    if (!check.ok) {
      throw new Error(`Refusing unsafe ${CHATHELPER_DATA_DIR_ENV}: ${check.reason ?? 'path cannot be confirmed safe'}`)
    }
    _userDataDir = path.resolve(envDir)
    return _userDataDir
  }

  const config = loadConfig()
  if (config.data.user_data_dir) {
    const check = validateChatHelperUserDataDir(config.data.user_data_dir, paths)
    if (!check.ok) {
      throw new Error(`Refusing unsafe configured data directory: ${check.reason ?? 'path cannot be confirmed safe'}`)
    }
    _userDataDir = path.resolve(config.data.user_data_dir)
    return _userDataDir
  }

  const defaultDir = getDefaultUserDataDir()
  const check = validateChatHelperUserDataDir(defaultDir, paths)
  if (!check.ok) {
    throw new Error(`Refusing unsafe default data directory: ${check.reason ?? 'path cannot be confirmed safe'}`)
  }
  _userDataDir = defaultDir
  writeConfigField('data', 'user_data_dir', _userDataDir)
  return _userDataDir
}

export function getDefaultUserDataDir(): string {
  return path.join(getSystemDataDir(), 'data')
}

// ==================== 旧版路径（迁移兼容） ====================

/**
 * 获取 Electron 旧版数据根目录（userData/data）
 * 仅供迁移检测使用，新代码请使用 getSystemDataDir/getUserDataDir
 */
export function getElectronLegacyDataDir(): string {
  const paths = getChatHelperPaths()
  try {
    const candidate = path.join(app.getPath('userData'), 'data')
    if (paths.originalChatLabRoots.some((root) => pathsOverlap(candidate, root))) {
      return path.join(paths.electronUserDataDir, 'data')
    }
    return candidate
  } catch (error) {
    console.error('[Paths] Error getting userData path:', error)
    return path.join(paths.electronUserDataDir, 'data')
  }
}

/**
 * 获取系统下载目录
 * 用于用户导出文件的默认位置
 */
export function getDownloadsDir(): string {
  try {
    return app.getPath('downloads')
  } catch (error) {
    console.error('[Paths] Error getting downloads path:', error)
    return path.join(process.cwd(), 'downloads')
  }
}

export function getDatabaseDir(): string {
  return path.join(getUserDataDir(), 'databases')
}

export function getVectorDir(): string {
  return path.join(getUserDataDir(), 'vector')
}

export function getAiDataDir(): string {
  return path.join(getSystemDataDir(), 'ai')
}

export function getSettingsDir(): string {
  return path.join(getSystemDataDir(), 'settings')
}

export function getCacheDir(): string {
  return path.join(getSystemDataDir(), 'cache')
}

export function getTempDir(): string {
  // Always use the ChatHelper temp root, even if bootstrap failed to export it.
  return getChatLabTempScopeDir('runtime', {
    env: { ...process.env, [CHATLAB_TEMP_ROOT_ENV]: getChatHelperPaths().tempRoot },
  })
}

export function getLogsDir(): string {
  return path.join(getSystemDataDir(), 'logs')
}

/**
 * 确保目录存在
 */
export function ensureDir(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true })
  }
}

/**
 * 确保所有应用目录存在（系统数据 + 用户数据）
 */
export function ensureAppDirs(): void {
  ensureDir(getSystemDataDir())
  ensureDir(getUserDataDir())
  ensureDir(getDatabaseDir())
  ensureDir(getVectorDir())
  ensureDir(getAiDataDir())
  ensureDir(getSettingsDir())
  ensureDir(getCacheDir())
  ensureDir(getTempDir())
  ensureDir(getLogsDir())
  ensureMarkerFile(getUserDataDir(), CHATLAB_MARKER_FILE)
}

export function setCachedUserDataDir(userDataDir: string): void {
  _userDataDir = userDataDir
}
