import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, beforeEach, mock, test } from 'node:test'
import * as dataDirSwitch from '../../../../packages/node-runtime/src/data-dir-switch'

const tempParent = process.env.CHATLAB_TEST_TMPDIR ?? (fs.existsSync('/private/tmp') ? '/private/tmp' : os.tmpdir())
const root = fs.mkdtempSync(path.join(tempParent, 'chatlab-desktop-paths-'))
const appDataDir = path.join(root, 'AppData', 'Roaming')
const electronUserDataDir = path.join(appDataDir, 'ChatHelper')
const documentsDir = path.join(root, 'Documents')
const systemRoot = path.join(root, '.chathelper')
const currentDir = path.join(root, 'current-data')
const targetDir = path.join(root, 'target-data')
const originalHome = process.env.HOME
const originalUserProfile = process.env.USERPROFILE
const originalDataDir = process.env.CHATHELPER_DATA_DIR
const originalLegacyDataDir = process.env.CHATLAB_DATA_DIR
let configuredUserDataDir = currentDir
let paths: typeof import('./locations.js') &
  typeof import('./data-dir-switch.js') &
  typeof import('./legacy-migration.js')

before(async () => {
  process.env.HOME = root
  process.env.USERPROFILE = root
  delete process.env.CHATHELPER_DATA_DIR
  delete process.env.CHATLAB_DATA_DIR

  await mock.module('electron', {
    namedExports: {
      app: {
        getPath(name: string) {
          if (name === 'userData') return electronUserDataDir
          if (name === 'appData') return appDataDir
          if (name === 'documents') return documentsDir
          if (name === 'downloads') return path.join(root, 'Downloads')
          if (name === 'exe') return path.join(root, 'app', 'ChatHelper')
          throw new Error(`Unexpected Electron path: ${name}`)
        },
      },
    },
  })
  await mock.module('@openchatlab/config', {
    namedExports: {
      getConfigDir: () => systemRoot,
      loadConfig: () => ({ data: { user_data_dir: configuredUserDataDir, electron_migration_done: false } }),
      writeConfigField(section: string, key: string, value: unknown) {
        if (section === 'data' && key === 'user_data_dir') configuredUserDataDir = String(value)
      },
    },
  })
  await mock.module('@openchatlab/node-runtime', { namedExports: dataDirSwitch })
  await mock.module('@openchatlab/node-runtime/temp-workspace', {
    namedExports: { getChatLabTempScopeDir: () => path.join(root, 'chatlab-temp', 'runtime') },
  })

  paths = {
    ...(await import('./locations.js')),
    ...(await import('./data-dir-switch.js')),
    ...(await import('./legacy-migration.js')),
  }
})

beforeEach(() => {
  for (const entry of fs.readdirSync(root)) fs.rmSync(path.join(root, entry), { recursive: true, force: true })
  fs.mkdirSync(electronUserDataDir, { recursive: true })
  fs.mkdirSync(appDataDir, { recursive: true })
  fs.mkdirSync(documentsDir, { recursive: true })
  fs.mkdirSync(path.join(currentDir, 'databases'), { recursive: true })
  fs.writeFileSync(path.join(currentDir, 'databases', 'current.db'), 'sqlite', 'utf-8')
  configuredUserDataDir = currentDir
  paths.setCachedUserDataDir(currentDir)
})

after(() => {
  if (originalHome === undefined) delete process.env.HOME
  else process.env.HOME = originalHome
  if (originalUserProfile === undefined) delete process.env.USERPROFILE
  else process.env.USERPROFILE = originalUserProfile
  if (originalDataDir === undefined) delete process.env.CHATHELPER_DATA_DIR
  else process.env.CHATHELPER_DATA_DIR = originalDataDir
  if (originalLegacyDataDir === undefined) delete process.env.CHATLAB_DATA_DIR
  else process.env.CHATLAB_DATA_DIR = originalLegacyDataDir
  fs.rmSync(root, { recursive: true, force: true })
})

test('managed CHATHELPER_DATA_DIR refuses both changing and resetting the data directory', () => {
  process.env.CHATHELPER_DATA_DIR = currentDir
  try {
    assert.equal(paths.setCustomDataDir(targetDir).success, false)
    assert.equal(paths.setCustomDataDir(null).success, false)
    assert.equal(paths.applyPendingDataDirMigration().success, true)
    assert.equal(configuredUserDataDir, currentDir)
  } finally {
    delete process.env.CHATHELPER_DATA_DIR
  }
})

test('inherited CHATLAB_DATA_DIR does not steer the ChatHelper data directory', () => {
  process.env.CHATLAB_DATA_DIR = targetDir
  try {
    assert.equal(paths.getUserDataDir(), currentDir)
    assert.equal(paths.setCustomDataDir(targetDir, true).success, true)
    assert.equal(paths.applyPendingDataDirMigration().success, true)
    assert.equal(configuredUserDataDir, targetDir)
  } finally {
    delete process.env.CHATLAB_DATA_DIR
  }
})

test('desktop creates isolated ChatHelper system directories', () => {
  paths.ensureAppDirs()
  assert.equal(paths.getSystemDataDir(), systemRoot)
  assert.equal(paths.getDefaultUserDataDir(), path.join(systemRoot, 'data'))
  assert.equal(fs.existsSync(path.join(currentDir, '.chatlab')), true)
  assert.equal(fs.existsSync(path.join(systemRoot, 'logs')), true)
  assert.equal(fs.existsSync(path.join(root, '.chatlab')), false)
  assert.equal(fs.existsSync(path.join(root, 'chatlab-temp', 'runtime')), true)
})

test('desktop paths switch configured data directories without deleting the source', () => {
  paths.ensureAppDirs()
  assert.equal(paths.getUserDataDir(), currentDir)
  assert.deepEqual(paths.setCustomDataDir(targetDir, true), {
    success: true,
    from: currentDir,
    to: targetDir,
    requiresRelaunch: true,
  })
  assert.equal(paths.applyPendingDataDirMigration().success, true)
  assert.equal(configuredUserDataDir, targetDir)
  assert.equal(fs.readFileSync(path.join(targetDir, 'databases', 'current.db'), 'utf-8'), 'sqlite')
  assert.equal(fs.existsSync(currentDir), true)
  assert.equal(dataDirSwitch.getPendingDataDirCleanups(systemRoot)[0]?.sourceDir, currentDir)
})

test('desktop refuses to migrate over a different database but allows an explicit path-only switch', () => {
  fs.mkdirSync(path.join(targetDir, 'databases'), { recursive: true })
  fs.writeFileSync(path.join(targetDir, 'databases', 'current.db'), 'backup')
  assert.equal(paths.setCustomDataDir(targetDir, true).success, false)
  assert.equal(paths.applyPendingDataDirMigration().skipped, true)
  assert.equal(configuredUserDataDir, currentDir)
  assert.equal(paths.setCustomDataDir(targetDir, false).success, true)
  assert.equal(paths.applyPendingDataDirMigration().success, true)
  assert.equal(configuredUserDataDir, targetDir)
})

test('desktop paths convert legacy automatic deletion into manual cleanup', () => {
  const legacyCleanupDir = path.join(root, 'legacy-cleanup-data')
  fs.mkdirSync(path.join(legacyCleanupDir, 'databases'), { recursive: true })
  fs.writeFileSync(path.join(legacyCleanupDir, '.chatlab'), 'ChatHelper Data Directory', 'utf-8')
  fs.writeFileSync(path.join(legacyCleanupDir, 'databases', 'legacy-cleanup.db'), 'sqlite', 'utf-8')
  fs.writeFileSync(
    path.join(electronUserDataDir, 'storage.json'),
    JSON.stringify({ pendingDeleteDir: legacyCleanupDir })
  )

  paths.preserveLegacyPendingDeleteDir()

  assert.equal(fs.existsSync(legacyCleanupDir), true)
  assert.equal(
    dataDirSwitch.getPendingDataDirCleanups(systemRoot).some((cleanup) => cleanup.sourceDir === legacyCleanupDir),
    true
  )
})

test('pending cleanup records for original ChatLab directories are discarded without deleting data', () => {
  const originalDir = path.join(root, '.chatlab')
  fs.mkdirSync(path.join(originalDir, 'databases'), { recursive: true })
  fs.writeFileSync(path.join(originalDir, 'databases', 'original.db'), 'original', 'utf-8')
  fs.writeFileSync(
    path.join(electronUserDataDir, 'storage.json'),
    JSON.stringify({ pendingDeleteDir: originalDir })
  )

  paths.preserveLegacyPendingDeleteDir()

  const storage = JSON.parse(fs.readFileSync(path.join(electronUserDataDir, 'storage.json'), 'utf-8'))
  assert.equal(storage.pendingDeleteDir, undefined)
  assert.equal(fs.readFileSync(path.join(originalDir, 'databases', 'original.db'), 'utf-8'), 'original')
  assert.equal(dataDirSwitch.getPendingDataDirCleanups(systemRoot).length, 0)
})

test('data directory switching rejects original roots, parents and symlink aliases', () => {
  const originalDir = path.join(root, '.chatlab')
  fs.mkdirSync(path.join(originalDir, 'databases'), { recursive: true })
  fs.writeFileSync(path.join(originalDir, 'databases', 'original.db'), 'original', 'utf-8')

  assert.equal(paths.setCustomDataDir(originalDir, true).success, false)
  assert.equal(paths.setCustomDataDir(root, true).success, false)
  assert.equal(paths.setCustomDataDir(documentsDir, true).success, false)
  assert.equal(paths.setCustomDataDir(path.join(documentsDir, 'ChatLab'), true).success, false)

  const aliasDir = path.join(root, 'original-alias')
  fs.symlinkSync(originalDir, aliasDir, process.platform === 'win32' ? 'junction' : 'dir')
  assert.equal(paths.setCustomDataDir(aliasDir, true).success, false)
  assert.equal(paths.applyPendingDataDirMigration().skipped, true)
  assert.equal(fs.existsSync(path.join(originalDir, 'databases', 'original.db')), true)
})

test('unified directory migration moves ChatHelper Electron system data into ~/.chathelper', () => {
  const oldElectronDataDir = path.join(electronUserDataDir, 'data')
  fs.mkdirSync(path.join(oldElectronDataDir, 'databases'), { recursive: true })
  fs.mkdirSync(path.join(oldElectronDataDir, 'ai'), { recursive: true })
  fs.mkdirSync(path.join(oldElectronDataDir, 'temp'), { recursive: true })
  fs.writeFileSync(path.join(oldElectronDataDir, 'databases', 'desktop.db'), 'sqlite', 'utf-8')
  fs.writeFileSync(path.join(oldElectronDataDir, 'ai', 'assistant.json'), '{}', 'utf-8')
  fs.writeFileSync(path.join(oldElectronDataDir, 'temp', 'stale.tmp'), 'temporary', 'utf-8')

  assert.equal(paths.needsUnifiedDirMigration(), true)
  assert.equal(paths.migrateToUnifiedDirs().success, true)
  assert.equal(configuredUserDataDir, oldElectronDataDir)
  assert.equal(fs.readFileSync(path.join(systemRoot, 'ai', 'assistant.json'), 'utf-8'), '{}')
  assert.equal(fs.existsSync(path.join(systemRoot, 'temp', 'stale.tmp')), false)
  assert.equal(fs.readFileSync(path.join(oldElectronDataDir, 'temp', 'stale.tmp'), 'utf-8'), 'temporary')
})

test('Documents/ChatLab is never treated as a ChatHelper migration source', () => {
  const legacyDir = path.join(documentsDir, 'ChatLab')
  fs.mkdirSync(path.join(legacyDir, 'databases'), { recursive: true })
  fs.writeFileSync(path.join(legacyDir, 'databases', 'legacy.db'), 'legacy', 'utf-8')

  assert.equal(paths.needsUnifiedDirMigration(), false)
  assert.equal(paths.migrateToUnifiedDirs().success, false)
  assert.equal(configuredUserDataDir, currentDir)
  assert.equal(fs.readFileSync(path.join(legacyDir, 'databases', 'legacy.db'), 'utf-8'), 'legacy')
})
