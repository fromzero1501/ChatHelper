/**
 * First module imported by the Electron main entry.
 *
 * It must run before any module that reads config/data paths, so Electron
 * identity, userData, config root and temp root are isolated up front.
 */

import { app } from 'electron'
import * as os from 'node:os'
import { applyChatHelperIdentity, type ApplyChatHelperIdentityResult } from './identity'

export const chatHelperIdentity: ApplyChatHelperIdentityResult = applyChatHelperIdentity(app, {
  env: process.env,
  platform: process.platform,
  home: os.homedir(),
  appData: app.getPath('appData'),
  documents: app.getPath('documents'),
  tempDir: os.tmpdir(),
})
