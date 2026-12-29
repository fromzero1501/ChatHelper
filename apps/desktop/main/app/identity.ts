/**
 * ChatHelper runtime identity and isolated path roots.
 *
 * This dev copy must never share Electron userData, the ~/.chatlab data root,
 * config/auth files, temp workspace, single-instance lock, or Windows AUMID
 * with ChatLab. Keep this module free of Electron imports so it can be unit
 * tested with Node's built-in test runner.
 */

import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { isDirectSymlink, pathsOverlap, validateIsolatedUserDataOverride } from '../paths/chathelper-guard'

export const CHATHELPER_APP_NAME = 'ChatHelper'
export const CHATHELPER_APP_ID = 'com.chathelper.dev'
export const CHATHELPER_SYSTEM_DIR_NAME = '.chathelper'
export const CHATHELPER_DATA_DIR_ENV = 'CHATHELPER_DATA_DIR'
export const CHATLAB_CONFIG_ROOT_ENV = 'OPENCHATLAB_CONFIG_ROOT'
export const CHATLAB_TEMP_ROOT_ENV = 'CHATLAB_TEMP_ROOT'

const CHATLAB_ENV_PREFIX = 'CHATLAB_'
const CHATHELPER_ENV_PREFIX = 'CHATHELPER_'
const E2E_USER_DATA_ENV = 'CHATLAB_E2E_USER_DATA_DIR'

export interface ChatHelperPaths {
  home: string
  appData: string
  documents: string
  tempParent: string
  systemRoot: string
  defaultUserDataDir: string
  electronUserDataDir: string
  configRoot: string
  tempRoot: string
  originalChatLabRoots: string[]
}

export interface ChatHelperPathInputs {
  home?: string
  appData?: string
  documents?: string
  tempDir?: string
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
}

export interface ChatHelperApplication {
  setName(name: string): void
  setPath(name: string, path: string): void
  setAppUserModelId?(id: string): void
}

export interface ApplyChatHelperIdentityResult {
  paths: ChatHelperPaths
  userDataDir: string
  testModeOverride: boolean
  removedEnvKeys: string[]
}

function defaultAppDataDir(platform: NodeJS.Platform, home: string, env: NodeJS.ProcessEnv): string {
  if (platform === 'win32') return env.APPDATA || path.join(home, 'AppData', 'Roaming')
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support')
  return env.XDG_CONFIG_HOME || path.join(home, '.config')
}

export function resolveChatHelperPaths(inputs: ChatHelperPathInputs = {}): ChatHelperPaths {
  const env = inputs.env ?? process.env
  const platform = inputs.platform ?? process.platform
  const home = path.resolve(inputs.home ?? os.homedir())
  const appData = path.resolve(inputs.appData ?? defaultAppDataDir(platform, home, env))
  const documents = path.resolve(inputs.documents ?? path.join(home, 'Documents'))
  const tempDir = path.resolve(inputs.tempDir ?? os.tmpdir())
  const systemRoot = path.join(home, CHATHELPER_SYSTEM_DIR_NAME)
  const tempRoot = platform === 'darwin' ? '/private/tmp/chathelper' : path.join(tempDir, 'chathelper')
  const originalTempRoot = platform === 'darwin' ? '/private/tmp/chatlab' : path.join(tempDir, 'chatlab')

  return {
    home,
    appData,
    documents,
    tempParent: tempDir,
    systemRoot,
    defaultUserDataDir: path.join(systemRoot, 'data'),
    electronUserDataDir: path.join(appData, CHATHELPER_APP_NAME),
    configRoot: systemRoot,
    tempRoot,
    originalChatLabRoots: [
      path.join(home, '.chatlab'),
      path.join(appData, 'ChatLab'),
      path.join(documents, 'ChatLab'),
      originalTempRoot,
    ],
  }
}

/**
 * Remove inherited ChatLab/ChatHelper variables so a parent ChatLab process or
 * shell profile cannot steer this app at the original data/config/auth roots.
 * CHATHELPER_DATA_DIR is the only inherited data-dir setting ChatHelper reads;
 * it is validated separately before use.
 */
export function stripInheritedChatLabEnv(env: NodeJS.ProcessEnv): string[] {
  const removed: string[] = []
  for (const key of Object.keys(env)) {
    if (key === CHATHELPER_DATA_DIR_ENV) continue
    if (
      key === CHATLAB_CONFIG_ROOT_ENV ||
      key.startsWith(CHATLAB_ENV_PREFIX) ||
      key.startsWith(CHATHELPER_ENV_PREFIX)
    ) {
      delete env[key]
      removed.push(key)
    }
  }
  return removed
}

export function applyChatHelperIdentity(
  app: ChatHelperApplication,
  options: ChatHelperPathInputs = {}
): ApplyChatHelperIdentityResult {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const isTestMode = env.TEST_MODE === 'true'
  const requestedTestUserData = isTestMode ? env[E2E_USER_DATA_ENV]?.trim() : undefined
  const paths = resolveChatHelperPaths({ ...options, env })

  if (requestedTestUserData) {
    const check = validateIsolatedUserDataOverride(requestedTestUserData, paths)
    if (!check.ok) {
      throw new Error(`Refusing unsafe ${E2E_USER_DATA_ENV}: ${check.reason ?? 'path cannot be confirmed safe'}`)
    }
  }
  if (isDirectSymlink(paths.electronUserDataDir)) {
    throw new Error('Refusing unsafe Electron userData: directory cannot be a symbolic link or junction')
  }
  if (paths.originalChatLabRoots.some((root) => pathsOverlap(paths.electronUserDataDir, root))) {
    throw new Error('Refusing unsafe Electron userData: directory overlaps an original ChatLab path')
  }

  const removedEnvKeys = stripInheritedChatLabEnv(env)
  const userDataDir = requestedTestUserData ? path.resolve(requestedTestUserData) : paths.electronUserDataDir

  // Electron's app.setPath throws when the userData directory does not exist yet.
  fs.mkdirSync(userDataDir, { recursive: true })
  app.setName(CHATHELPER_APP_NAME)
  app.setPath('userData', userDataDir)
  if (platform === 'win32') {
    if (typeof app.setAppUserModelId !== 'function') {
      throw new Error('Electron app.setAppUserModelId is required to isolate the Windows AppUserModelID')
    }
    app.setAppUserModelId(CHATHELPER_APP_ID)
  }

  env[CHATLAB_CONFIG_ROOT_ENV] = paths.configRoot
  env[CHATLAB_TEMP_ROOT_ENV] = paths.tempRoot

  return { paths, userDataDir, testModeOverride: Boolean(requestedTestUserData), removedEnvKeys }
}
