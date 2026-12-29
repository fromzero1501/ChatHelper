// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import test from 'node:test'
import { registerAnalyticsHandlers } from '../analytics.ts'
import { ElectronPlatformAdapter } from '../../../../src/services/platform/electron.ts'

test('the development desktop never offers an upstream installer or sends activity', async () => {
  const handlers = new Map()
  registerAnalyticsHandlers({ handle: (key, handler) => handlers.set(key, handler) })
  assert.equal(handlers.get('analytics:getEnabled')(), false)
  assert.deepEqual(handlers.get('analytics:setEnabled')(null, true), { success: false })
  assert.equal(handlers.get('analytics:trackDailyActive')(null, 'en'), undefined)
  assert.equal(handlers.get('analytics:track')(null, 'app_started'), undefined)
  const platform = new ElectronPlatformAdapter({ app: { fetchRemoteConfig() { throw new Error('Unexpected upstream request') } } })
  const status = await platform.getUpdateInfo('1.0.0')
  assert.equal(status.hasUpdate, false)
  assert.equal(status.currentVersion, '1.0.0')
  assert.ok(status.error)
})
