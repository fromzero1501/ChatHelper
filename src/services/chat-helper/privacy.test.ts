// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import test from 'node:test'
import { overlapsPrivate } from './privacy.ts'
import { createReplySession } from './reply.ts'

test('checks local private constraints', () => {
  for (const [text, limits, expected] of [
    ['预算是 ５，４００ 元', '上限5400', true],
    ['是急着搬家', '不要透露急着搬家', true],
    ['不要担心', '不要透露急着搬家', false],
    ['出价 5300', '最高5400', false],
    ['这周末可以自提', '', false],
    ['可以再聊聊吗？', '；，', false],
  ] as const) {
    assert.equal(overlapsPrivate(text, limits), expected, text)
  }
})

test('stops before the provider when a private amount also occurs in the public goal', async () => {
  let calls = 0
  const session = createReplySession(async () => {
    calls++
    return '不会返回'
  })
  await assert.rejects(
    session.generate({ incoming: '你好', mode: 'auto', goal: '出价５４００', limits: '最高5400' }),
    /私密/
  )
  assert.equal(calls, 0)
})
