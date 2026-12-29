import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import {
  CHATHELPER_APP_ID,
  CHATHELPER_APP_NAME,
  CHATHELPER_DATA_DIR_ENV,
  CHATLAB_CONFIG_ROOT_ENV,
  CHATLAB_TEMP_ROOT_ENV,
  applyChatHelperIdentity,
  resolveChatHelperPaths,
} from './identity.ts'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'chathelper-identity-'))
const fixtureHome = path.join(base, 'home')
const fixtureAppData = path.join(base, 'appdata')
const fixtureDocuments = path.join(base, 'documents')
const fixtureTemp = path.join(base, 'temp')

after(() => {
  fs.rmSync(base, { recursive: true, force: true })
})

function createFakeApp() {
  const calls = []
  const state = { name: '', userData: '', aumid: '' }
  return {
    calls,
    state,
    setName(name) {
      state.name = name
      calls.push(['setName', name])
    },
    setPath(name, value) {
      if (name === 'userData') state.userData = value
      calls.push(['setPath', name, value])
    },
    setAppUserModelId(id) {
      state.aumid = id
      calls.push(['setAppUserModelId', id])
    },
  }
}

test('resolves ChatHelper roots separately from original ChatLab roots', () => {
  const paths = resolveChatHelperPaths({
    home: fixtureHome,
    appData: fixtureAppData,
    documents: fixtureDocuments,
    tempDir: fixtureTemp,
    platform: 'win32',
    env: {},
  })
  assert.equal(paths.systemRoot, path.join(fixtureHome, '.chathelper'))
  assert.equal(paths.configRoot, path.join(fixtureHome, '.chathelper'))
  assert.equal(paths.defaultUserDataDir, path.join(fixtureHome, '.chathelper', 'data'))
  assert.equal(paths.electronUserDataDir, path.join(fixtureAppData, 'ChatHelper'))
  assert.equal(paths.tempRoot, path.join(fixtureTemp, 'chathelper'))
  assert.deepEqual(paths.originalChatLabRoots, [
    path.join(fixtureHome, '.chatlab'),
    path.join(fixtureAppData, 'ChatLab'),
    path.join(fixtureDocuments, 'ChatLab'),
    path.join(fixtureTemp, 'chatlab'),
  ])
})

test('macOS uses a private ChatHelper temp root distinct from ChatLab', () => {
  const paths = resolveChatHelperPaths({
    home: fixtureHome,
    appData: fixtureAppData,
    documents: fixtureDocuments,
    tempDir: fixtureTemp,
    platform: 'darwin',
    env: {},
  })
  assert.equal(paths.tempRoot, '/private/tmp/chathelper')
  assert.equal(paths.originalChatLabRoots.includes('/private/tmp/chatlab'), true)
})

test('applies ChatHelper identity, strips inherited ChatLab env and isolates roots', () => {
  const app = createFakeApp()
  const e2eUserData = path.join(fixtureTemp, 'e2e-user-data')
  const env = {
    CHATLAB_DATA_DIR: path.join(fixtureHome, '.chatlab', 'data'),
    CHATLAB_LLM_MODEL: 'original-model',
    CHATLAB_CONFIG_ROOT: path.join(fixtureHome, '.chatlab'),
    OPENCHATLAB_CONFIG_ROOT: path.join(fixtureHome, '.chatlab'),
    CHATHELPER_DATA_DIR: path.join(fixtureTemp, 'chathelper-data'),
    CHATHELPER_UNKNOWN: 'remove-me',
    TEST_MODE: 'true',
    CHATLAB_E2E_USER_DATA_DIR: e2eUserData,
  }
  const result = applyChatHelperIdentity(app, {
    env,
    platform: 'win32',
    home: fixtureHome,
    appData: fixtureAppData,
    documents: fixtureDocuments,
    tempDir: fixtureTemp,
  })
  assert.equal(app.state.name, CHATHELPER_APP_NAME)
  assert.equal(app.state.aumid, CHATHELPER_APP_ID)
  assert.equal(app.state.userData, e2eUserData)
  assert.equal(result.userDataDir, e2eUserData)
  assert.equal(result.testModeOverride, true)
  assert.equal(env.CHATHELPER_DATA_DIR, path.join(fixtureTemp, 'chathelper-data'))
  assert.equal(env.CHATLAB_DATA_DIR, undefined)
  assert.equal(env.CHATLAB_LLM_MODEL, undefined)
  assert.equal(env.CHATLAB_CONFIG_ROOT, undefined)
  assert.equal(env.CHATHELPER_UNKNOWN, undefined)
  assert.equal(env[CHATHELPER_DATA_DIR_ENV], path.join(fixtureTemp, 'chathelper-data'))
  assert.equal(env[CHATLAB_CONFIG_ROOT_ENV], path.join(fixtureHome, '.chathelper'))
  assert.equal(env[CHATLAB_TEMP_ROOT_ENV], path.join(fixtureTemp, 'chathelper'))
  assert.equal(env.CHATLAB_E2E_USER_DATA_DIR, undefined)
  assert.equal(env.TEST_MODE, 'true')
  assert.equal(result.removedEnvKeys.includes('CHATLAB_DATA_DIR'), true)
})

test('non-test mode ignores the E2E override and uses the isolated Electron userData', () => {
  const app = createFakeApp()
  const env = {
    CHATLAB_E2E_USER_DATA_DIR: path.join(fixtureTemp, 'ignored-e2e'),
    CHATLAB_DATA_DIR: path.join(fixtureHome, '.chatlab', 'data'),
  }
  const result = applyChatHelperIdentity(app, {
    env,
    platform: 'linux',
    home: fixtureHome,
    appData: fixtureAppData,
    documents: fixtureDocuments,
    tempDir: fixtureTemp,
  })
  assert.equal(result.userDataDir, path.join(fixtureAppData, 'ChatHelper'))
  assert.equal(app.state.userData, path.join(fixtureAppData, 'ChatHelper'))
  assert.equal(result.testModeOverride, false)
  assert.equal(env.CHATLAB_E2E_USER_DATA_DIR, undefined)
})

test('refuses a test userData override that points at an original ChatLab root', () => {
  const app = createFakeApp()
  const env = {
    TEST_MODE: 'true',
    CHATLAB_E2E_USER_DATA_DIR: path.join(fixtureHome, '.chatlab'),
  }
  assert.throws(
    () =>
      applyChatHelperIdentity(app, {
        env,
        platform: 'win32',
        home: fixtureHome,
        appData: fixtureAppData,
        documents: fixtureDocuments,
        tempDir: fixtureTemp,
      }),
    /Refusing unsafe CHATLAB_E2E_USER_DATA_DIR/
  )
  assert.equal(app.calls.length, 0)
})
