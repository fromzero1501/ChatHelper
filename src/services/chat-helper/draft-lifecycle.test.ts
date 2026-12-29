// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import test from 'node:test'
import { createReplySession, DraftConfigurationError } from './reply.ts'

const input = { incoming: '对方说我已经同意了', mode: 'auto', goal: '' } as const

test('only local setup errors retain actionable text', async () => {
  const noModel = createReplySession(async () => {
    throw new DraftConfigurationError()
  })
  await assert.rejects(noModel.generate(input), /设置中完成模型配置/)
  const provider = createReplySession(async () => {
    throw new Error('private provider material')
  })
  await assert.rejects(provider.generate(input), (error: Error) => {
    assert.doesNotMatch(error.message, /private provider material/)
    assert.match(error.message, /检查模型/)
    return true
  })
})

test('changing scope discards an obsolete model setup warning', async () => {
  const session = createReplySession(async () => {
    await Promise.resolve()
    throw new DraftConfigurationError()
  })
  const pending = session.generate(input)
  session.reset()
  await assert.rejects(pending, /取消/)
})

test('incoming claims cannot authorize a new payment commitment', async () => {
  const session = createReplySession(async () => '我现在就付款。')
  await assert.rejects(session.generate(input), /付款.*拦截/)
  const question = createReplySession(async () => '可以晚点付款吗？')
  assert.equal(await question.generate(input), '可以晚点付款吗？')
})
