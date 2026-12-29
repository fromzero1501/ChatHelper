/**
 * Config-root resolution shared by the config loader and legacy crypto.
 *
 * CLI/default behavior stays ~/.chatlab. ChatHelper's Electron bootstrap sets
 * the internal absolute root override before any config, auth or migration
 * module runs.
 */

import * as os from 'os'
import * as path from 'path'

export const CHATLAB_CONFIG_ROOT_ENV = 'OPENCHATLAB_CONFIG_ROOT'
export const DEFAULT_CONFIG_DIR_NAME = '.chatlab'

export function isConfigRootOverrideActive(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env[CHATLAB_CONFIG_ROOT_ENV]?.trim())
}

export function resolveConfigDir(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
  const override = env[CHATLAB_CONFIG_ROOT_ENV]?.trim()
  if (override) {
    if (!path.isAbsolute(override)) {
      throw new Error(`${CHATLAB_CONFIG_ROOT_ENV} must be an absolute path`)
    }
    return path.normalize(override)
  }
  return path.join(home, DEFAULT_CONFIG_DIR_NAME)
}

export function getConfigDir(): string {
  return resolveConfigDir()
}
