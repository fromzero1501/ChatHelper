/**
 * Path isolation guards for ChatHelper data directories.
 *
 * Every guard resolves symlinks/junctions and missing tails before comparing,
 * and refuses the operation when resolution fails. Original ChatLab roots are
 * protected in both directions so selecting/cleaning a parent directory (home,
 * Documents, appData, temp) is also rejected.
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import type { ChatHelperPaths } from '../app/identity'

export interface PathGuardResult {
  ok: boolean
  reason?: string
  canonical?: string
}

function comparisonKey(value: string): string {
  return process.platform === 'win32' || process.platform === 'darwin' ? value.toLowerCase() : value
}

/** Resolve an absolute path through existing symlinks/junctions and missing tails. */
export function canonicalizePath(input: string): string | null {
  try {
    if (typeof input !== 'string' || input.trim() === '' || !path.isAbsolute(input)) return null
    let current = path.resolve(input)
    const missing: string[] = []

    for (let depth = 0; depth < 256; depth += 1) {
      try {
        fs.lstatSync(current)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null
        const parent = path.dirname(current)
        if (parent === current) return null
        missing.unshift(path.basename(current))
        current = parent
        continue
      }

      let real: string
      try {
        real = fs.realpathSync.native(current)
      } catch {
        return null
      }

      if (missing.length > 0) {
        let realStat: fs.Stats
        try {
          realStat = fs.statSync(real)
        } catch {
          return null
        }
        if (!realStat.isDirectory()) return null
      }

      const joined = path.normalize(path.join(real, ...missing))
      return comparisonKey(joined)
    }

    return null
  } catch {
    return null
  }
}

export function isPathSameOrInside(child: string, parent: string): boolean {
  if (child === parent) return true
  const prefix = parent.endsWith(path.sep) ? parent : `${parent}${path.sep}`
  return child.startsWith(prefix)
}

/** Returns true when paths overlap or either side cannot be resolved safely. */
export function pathsOverlap(a: string, b: string): boolean {
  const canonicalA = canonicalizePath(a)
  const canonicalB = canonicalizePath(b)
  if (!canonicalA || !canonicalB) return true
  return isPathSameOrInside(canonicalA, canonicalB) || isPathSameOrInside(canonicalB, canonicalA)
}

export function isDirectSymlink(target: string): boolean {
  try {
    return fs.lstatSync(path.resolve(target)).isSymbolicLink()
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return false
    return true
  }
}

/** Returns true when existing entries under root contain a symbolic link or cannot be inspected. */
export function containsSymlink(root: string): boolean {
  const rootCanonical = canonicalizePath(root)
  if (!rootCanonical) return true
  const stack = [path.resolve(root)]
  let inspected = 0
  while (stack.length > 0) {
    const current = stack.pop()!
    let stat: fs.Stats
    try {
      stat = fs.lstatSync(current)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      return true
    }
    if (stat.isSymbolicLink()) return true
    if (!stat.isDirectory()) continue
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return true
    }
    for (const entry of entries) {
      inspected += 1
      if (inspected > 50000) return true
      if (entry.isSymbolicLink()) return true
      if (entry.isDirectory()) stack.push(path.join(current, entry.name))
    }
  }
  return false
}

function reject(reason: string): PathGuardResult {
  return { ok: false, reason }
}

/** Validate a user-selected data directory before reading, switching to, or migrating into it. */
export function validateChatHelperUserDataDir(target: string, paths: ChatHelperPaths): PathGuardResult {
  if (typeof target !== 'string' || target.trim() === '' || !path.isAbsolute(target)) {
    return reject('Data directory must be an absolute path')
  }
  const canonical = canonicalizePath(target)
  if (!canonical) return reject('Cannot resolve data directory safely')
  if (isDirectSymlink(target)) return reject('Data directory cannot be a symbolic link or junction')

  for (const original of paths.originalChatLabRoots) {
    if (pathsOverlap(target, original)) return reject(`Data directory overlaps original ChatLab path: ${original}`)
  }

  const systemRoot = canonicalizePath(paths.systemRoot)
  const configRoot = canonicalizePath(paths.configRoot)
  const electronUserDataDir = canonicalizePath(paths.electronUserDataDir)
  const defaultDataDir = canonicalizePath(paths.defaultUserDataDir)
  const legacyElectronDataDir = canonicalizePath(path.join(paths.electronUserDataDir, 'data'))
  if (!systemRoot || !configRoot || !electronUserDataDir || !defaultDataDir || !legacyElectronDataDir) {
    return reject('Cannot resolve ChatHelper directory roots safely')
  }

  for (const [label, root] of [
    ['system root', systemRoot],
    ['config root', configRoot],
    ['Electron userData', electronUserDataDir],
  ] as const) {
    if (canonical === root || isPathSameOrInside(root, canonical)) {
      return reject(`Data directory cannot equal or contain the ChatHelper ${label}`)
    }
  }
  if (isPathSameOrInside(canonical, electronUserDataDir) && !isPathSameOrInside(canonical, legacyElectronDataDir)) {
    return reject('Data directory cannot be inside ChatHelper Electron userData')
  }

  // Inside ~/.chathelper, only the dedicated data subtree is allowed.
  if (isPathSameOrInside(canonical, systemRoot) && !isPathSameOrInside(canonical, defaultDataDir)) {
    return reject('Data directory inside ChatHelper system root must stay under its data directory')
  }

  for (const reserved of [
    path.join(paths.systemRoot, 'ai'),
    path.join(paths.systemRoot, 'settings'),
    path.join(paths.systemRoot, 'cache'),
    path.join(paths.systemRoot, 'logs'),
    path.join(paths.systemRoot, 'nlp'),
    paths.tempRoot,
  ]) {
    if (pathsOverlap(target, reserved)) return reject(`Data directory overlaps reserved ChatHelper path: ${reserved}`)
  }

  return { ok: true, canonical }
}

/** Validate the test-only Electron userData override. */
export function validateIsolatedUserDataOverride(target: string, paths: ChatHelperPaths): PathGuardResult {
  if (typeof target !== 'string' || target.trim() === '' || !path.isAbsolute(target)) {
    return reject('Override userData directory must be an absolute path')
  }
  if (isDirectSymlink(target)) return reject('Override userData directory cannot be a symbolic link or junction')
  const canonical = canonicalizePath(target)
  if (!canonical) return reject('Cannot resolve override userData directory safely')
  for (const original of paths.originalChatLabRoots) {
    if (pathsOverlap(target, original)) return reject(`Override userData overlaps original ChatLab path: ${original}`)
  }
  for (const own of [paths.systemRoot, paths.configRoot, paths.electronUserDataDir, paths.tempRoot]) {
    if (pathsOverlap(target, own)) return reject(`Override userData overlaps ChatHelper path: ${own}`)
  }
  return { ok: true, canonical }
}

/** Validate pending data-dir migration source and destination before copy/config write. */
export function validatePendingDataDirMigrationPaths(
  from: string,
  to: string,
  paths: ChatHelperPaths
): PathGuardResult {
  const fromCheck = validateChatHelperUserDataDir(from, paths)
  if (!fromCheck.ok) return reject(`Unsafe migration source: ${fromCheck.reason}`)
  const toCheck = validateChatHelperUserDataDir(to, paths)
  if (!toCheck.ok) return reject(`Unsafe migration destination: ${toCheck.reason}`)
  if (containsSymlink(from)) return reject('Migration source contains symbolic links or cannot be inspected')
  if (
    fromCheck.canonical !== toCheck.canonical &&
    (isPathSameOrInside(fromCheck.canonical!, toCheck.canonical!) ||
      isPathSameOrInside(toCheck.canonical!, fromCheck.canonical!))
  ) {
    return reject('Migration source and destination cannot overlap')
  }
  return { ok: true, canonical: toCheck.canonical }
}

/** Validate a pending clean-up entry before registering or executing its deletion. */
export function validatePendingCleanupSource(
  sourceDir: string,
  paths: ChatHelperPaths,
  currentUserDataDir: string
): PathGuardResult {
  if (typeof sourceDir !== 'string' || sourceDir.trim() === '' || !path.isAbsolute(sourceDir)) {
    return reject('Cleanup directory must be an absolute path')
  }
  const canonical = canonicalizePath(sourceDir)
  if (!canonical) return reject('Cannot resolve cleanup directory safely')
  if (isDirectSymlink(sourceDir)) return reject('Cleanup directory cannot be a symbolic link or junction')

  for (const original of paths.originalChatLabRoots) {
    if (pathsOverlap(sourceDir, original)) return reject(`Cleanup directory overlaps original ChatLab path: ${original}`)
  }

  const current = canonicalizePath(currentUserDataDir)
  const systemRoot = canonicalizePath(paths.systemRoot)
  const configRoot = canonicalizePath(paths.configRoot)
  const electronRoot = canonicalizePath(paths.electronUserDataDir)
  const defaultDataDir = canonicalizePath(paths.defaultUserDataDir)
  const legacyElectronDataDir = canonicalizePath(path.join(paths.electronUserDataDir, 'data'))
  const tempRoot = canonicalizePath(paths.tempRoot)
  if (
    !current ||
    !systemRoot ||
    !configRoot ||
    !electronRoot ||
    !defaultDataDir ||
    !legacyElectronDataDir ||
    !tempRoot
  ) {
    return reject('Cannot resolve protected ChatHelper paths safely')
  }
  if (canonical === path.parse(canonical).root) return reject('Cleanup directory cannot be a filesystem root')

  for (const [label, root] of [
    ['system root', systemRoot],
    ['config root', configRoot],
    ['Electron userData', electronRoot],
    ['temp root', tempRoot],
    ['current user data', current],
  ] as const) {
    const allowedDataSubtree =
      label === 'system root' || label === 'config root'
        ? defaultDataDir
        : label === 'Electron userData'
          ? legacyElectronDataDir
          : null
    if (allowedDataSubtree && isPathSameOrInside(canonical, allowedDataSubtree)) continue
    if (pathsOverlap(sourceDir, root)) return reject(`Cleanup directory overlaps protected ChatHelper path: ${root}`)
  }

  return { ok: true, canonical }
}
