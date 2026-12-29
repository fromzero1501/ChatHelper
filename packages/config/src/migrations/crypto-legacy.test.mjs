import assert from 'node:assert/strict'
import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { decryptApiKey, getDeviceKeyPaths } from './crypto-legacy.ts'

const SALT = 'chatlab-api-key-encryption-v1'
const ENV = 'OPENCHATLAB_CONFIG_ROOT'
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'chathelper-crypto-'))
const isolatedRoot = path.join(base, 'isolated-root')
const fakeHome = path.join(base, 'home')
fs.mkdirSync(isolatedRoot, { recursive: true })
fs.mkdirSync(fakeHome, { recursive: true })

function encryptWithKey(plain, key) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  const authTag = cipher.getAuthTag()
  return `enc:${iv.toString('base64')}:${authTag.toString('base64')}:${ciphertext.toString('base64')}`
}

function derivedKey(deviceKey) {
  return createHash('sha256').update(deviceKey + SALT).digest()
}

test('isolated ChatHelper mode never lists original ChatLab device-key paths', () => {
  const env = { [ENV]: isolatedRoot }
  for (const platform of ['win32', 'darwin', 'linux']) {
    const keyPaths = getDeviceKeyPaths({ env, platform, home: fakeHome, configDir: isolatedRoot })
    assert.deepEqual(keyPaths, [path.join(isolatedRoot, '.device-key')])
    for (const keyPath of keyPaths) {
      assert.equal(keyPath.includes('.chatlab'), false)
      assert.equal(keyPath.includes('ChatLab'), false)
    }
  }
  assert.equal(getDeviceKeyPaths({ env: {}, platform: 'win32', home: fakeHome }).length, 2)
})

test('isolated ChatHelper mode decrypts only with the new root key and no fallback key', () => {
  const previous = process.env[ENV]
  process.env[ENV] = isolatedRoot
  try {
    const deviceKey = 'c'.repeat(48)
    fs.writeFileSync(path.join(isolatedRoot, '.device-key'), deviceKey, 'utf-8')
    const value = encryptWithKey('decrypted-secret', derivedKey(deviceKey))
    assert.equal(decryptApiKey(value), 'decrypted-secret')

    const fallbackKey = createHash('sha256').update('chatlab-fallback-key' + SALT).digest()
    const fallbackValue = encryptWithKey('fallback-secret', fallbackKey)
    assert.equal(decryptApiKey(fallbackValue), '')
  } finally {
    if (previous === undefined) delete process.env[ENV]
    else process.env[ENV] = previous
    fs.rmSync(base, { recursive: true, force: true })
  }
})
