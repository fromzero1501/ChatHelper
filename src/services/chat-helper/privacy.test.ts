// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { overlapsPrivate } from './privacy'
import { createReplySession } from './reply'

describe('local private constraint checks', () => {
  it.each([
    ['预算是 ５，４００ 元', '上限5400', true],
    ['是急着搬家', '不要透露急着搬家', true],
    ['不要担心', '不要透露急着搬家', false],
    ['出价 5300', '最高5400', false],
    ['这周末可以自提', '', false],
    ['可以再聊聊吗？', '；，', false],
  ] as const)('checks %s against local constraints', (text, limits, expected) => {
    expect(overlapsPrivate(text, limits)).toBe(expected)
  })

  it('stops before the provider when a private amount also occurs in the public goal', async () => {
    let calls = 0
    const session = createReplySession(async () => {
      calls++
      return '不会返回'
    })
    await expect(
      session.generate({ incoming: '你好', mode: 'auto', goal: '出价５４００', limits: '最高5400' })
    ).rejects.toThrow('私密')
    expect(calls).toBe(0)
  })
})
