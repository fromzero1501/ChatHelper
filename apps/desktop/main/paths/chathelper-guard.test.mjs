import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import { resolveChatHelperPaths } from '../app/identity.ts'
import {
  canonicalizePath,
  containsSymlink,
  validateChatHelperUserDataDir,
  validateIsolatedUserDataOverride,
  validatePendingCleanupSource,
  validatePendingDataDirMigrationPaths,
} from './chathelper-guard.ts'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'chathelper-guard-'))
const home = path.join(base, 'home')
const appData = path.join(base, 'appdata')
const documents = path.join(base, 'documents')
const tempDir = path.join(base, 'temp')
const originalHome = path.join(home, '.chatlab')
const originalAppData = path.join(appData, 'ChatLab')
const originalDocuments = path.join(documents, 'ChatLab')
const originalTemp = path.join(tempDir, 'chatlab')
const paths = resolveChatHelperPaths({ home, appData, documents, tempDir, platform: process.platform, env: {} })

for (const dir of [home, appData, documents, tempDir, originalHome, originalAppData, originalDocuments, originalTemp, paths.systemRoot, paths.electronUserDataDir, paths.tempRoot]) {
  fs.mkdirSync(dir, { recursive: true })
}

function linkDir(target, link) {
  fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir')
}

after(() => {
  fs.rmSync(base, { recursive: true, force: true })
})

test('accepts the default ChatHelper data directory and a separate external directory', () => {
  assert.equal(validateChatHelperUserDataDir(paths.defaultUserDataDir, paths).ok, true)
  assert.equal(validateChatHelperUserDataDir(path.join(paths.defaultUserDataDir, 'nested'), paths).ok, true)
  const external = path.join(base, 'external-data')
  fs.mkdirSync(external, { recursive: true })
  assert.equal(validateChatHelperUserDataDir(external, paths).ok, true)
})

test('rejects original ChatLab roots, their parents, their children and ChatHelper roots', () => {
  const rejected = [
    ...paths.originalChatLabRoots,
    home,
    appData,
    documents,
    tempDir,
    path.join(originalHome, 'data'),
    paths.systemRoot,
    paths.electronUserDataDir,
    path.join(paths.electronUserDataDir, 'profile'),
    path.join(paths.systemRoot, 'ai'),
    path.join(paths.systemRoot, 'logs'),
    paths.tempRoot,
    'relative-data-dir',
  ]
  for (const candidate of rejected) {
    const result = validateChatHelperUserDataDir(candidate, paths)
    assert.equal(result.ok, false, candidate)
  }
})

test('allows the legacy ChatHelper Electron data subtree but not other userData paths', () => {
  assert.equal(validateChatHelperUserDataDir(path.join(paths.electronUserDataDir, 'data'), paths).ok, true)
  assert.equal(validateChatHelperUserDataDir(path.join(paths.electronUserDataDir, 'data', 'nested'), paths).ok, true)
})

test('rejects symlink and junction aliases of original roots and direct symlink targets', () => {
  const alias = path.join(base, 'alias-to-original')
  linkDir(originalHome, alias)
  assert.equal(validateChatHelperUserDataDir(alias, paths).ok, false)
  assert.equal(validateChatHelperUserDataDir(path.join(alias, 'data'), paths).ok, false)
  assert.equal(canonicalizePath(alias), canonicalizePath(originalHome))

  const aliasHome = path.join(base, 'alias-home')
  linkDir(home, aliasHome)
  assert.equal(validateChatHelperUserDataDir(aliasHome, paths).ok, false)
  assert.equal(validateChatHelperUserDataDir(path.join(aliasHome, '.chatlab'), paths).ok, false)

  const safeDir = path.join(base, 'safe-target')
  fs.mkdirSync(safeDir, { recursive: true })
  const safeAlias = path.join(base, 'safe-alias')
  linkDir(safeDir, safeAlias)
  assert.equal(validateChatHelperUserDataDir(safeAlias, paths).ok, false)
})

test('test override validation accepts isolated dirs and rejects original or own roots', () => {
  const isolated = path.join(base, 'isolated-e2e')
  fs.mkdirSync(isolated, { recursive: true })
  assert.equal(validateIsolatedUserDataOverride(isolated, paths).ok, true)
  for (const candidate of [originalHome, home, paths.systemRoot, paths.electronUserDataDir, paths.tempRoot, 'relative']) {
    assert.equal(validateIsolatedUserDataOverride(candidate, paths).ok, false, candidate)
  }
})

test('migration path validation rejects original roots, parents, overlaps and symlinked sources', () => {
  const from = path.join(base, 'migration-from')
  const to = path.join(base, 'migration-to')
  fs.mkdirSync(from, { recursive: true })
  assert.equal(validatePendingDataDirMigrationPaths(from, to, paths).ok, true)
  assert.equal(containsSymlink(from), false)

  for (const candidate of [originalHome, originalDocuments, home, tempDir, paths.systemRoot]) {
    assert.equal(validatePendingDataDirMigrationPaths(candidate, to, paths).ok, false, candidate)
    assert.equal(validatePendingDataDirMigrationPaths(from, candidate, paths).ok, false, candidate)
  }
  assert.equal(validatePendingDataDirMigrationPaths(from, path.join(from, 'nested'), paths).ok, false)
  assert.equal(validatePendingDataDirMigrationPaths(path.join(from, 'nested'), from, paths).ok, false)

  const linkedFrom = path.join(base, 'migration-from-with-link')
  fs.mkdirSync(linkedFrom, { recursive: true })
  linkDir(originalDocuments, path.join(linkedFrom, 'link'))
  assert.equal(containsSymlink(linkedFrom), true)
  assert.equal(validatePendingDataDirMigrationPaths(linkedFrom, to, paths).ok, false)
})

test('cleanup validation allows ChatHelper data subtrees and rejects original, parents, current and aliases', () => {
  const externalCurrent = path.join(base, 'external-current')
  fs.mkdirSync(externalCurrent, { recursive: true })
  assert.equal(validatePendingCleanupSource(paths.defaultUserDataDir, paths, externalCurrent).ok, true)
  assert.equal(validatePendingCleanupSource(path.join(paths.defaultUserDataDir, 'nested'), paths, externalCurrent).ok, true)
  assert.equal(validatePendingCleanupSource('', paths, externalCurrent).ok, false)
  const oldData = path.join(base, 'old-data')
  fs.mkdirSync(oldData, { recursive: true })
  assert.equal(validatePendingCleanupSource(oldData, paths, externalCurrent).ok, true)

  const legacyElectronData = path.join(paths.electronUserDataDir, 'data')
  assert.equal(validatePendingCleanupSource(legacyElectronData, paths, externalCurrent).ok, true)

  for (const candidate of [
    originalHome,
    originalDocuments,
    home,
    appData,
    documents,
    tempDir,
    path.join(originalHome, 'data'),
    path.join(paths.systemRoot, 'ai'),
    path.join(paths.systemRoot, 'logs'),
    paths.systemRoot,
  ]) {
    assert.equal(validatePendingCleanupSource(candidate, paths, externalCurrent).ok, false, candidate)
  }
  assert.equal(validatePendingCleanupSource(oldData, paths, oldData).ok, false)
  assert.equal(validatePendingCleanupSource(externalCurrent, paths, externalCurrent).ok, false)
  assert.equal(validatePendingCleanupSource(path.parse(base).root, paths, externalCurrent).ok, false)

  const alias = path.join(base, 'alias-old-data')
  linkDir(oldData, alias)
  assert.equal(validatePendingCleanupSource(alias, paths, externalCurrent).ok, false)
})
