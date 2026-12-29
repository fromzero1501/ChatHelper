import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { CHATLAB_CONFIG_ROOT_ENV, isConfigRootOverrideActive, resolveConfigDir } from './root.ts'

const fakeHome = path.resolve('fixture-home')

test('defaults to ~/.chatlab when no ChatHelper root override is set', () => {
  assert.equal(resolveConfigDir({}, fakeHome), path.join(fakeHome, '.chatlab'))
  assert.equal(isConfigRootOverrideActive({}), false)
})

test('uses the ChatHelper root override dynamically and rejects relative roots', () => {
  const first = path.resolve('fixture-root-one')
  const second = path.resolve('fixture-root-two')
  assert.equal(resolveConfigDir({ [CHATLAB_CONFIG_ROOT_ENV]: first }, fakeHome), first)
  assert.equal(resolveConfigDir({ [CHATLAB_CONFIG_ROOT_ENV]: second }, fakeHome), second)
  assert.equal(isConfigRootOverrideActive({ [CHATLAB_CONFIG_ROOT_ENV]: first }), true)
  assert.throws(() => resolveConfigDir({ [CHATLAB_CONFIG_ROOT_ENV]: 'relative-root' }, fakeHome), /must be an absolute path/)
})
