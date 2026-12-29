// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { collectReply } from './response-stream'

describe('draft completion before copy', () => {
  it('keeps reasoning out and includes text in the final event', () => {
    const r = collectReply(new AbortController().signal)
    r.accept({ thinking: '分析过程' })
    r.accept({ content: '你好' })
    r.accept({ content: '！', finishReason: 'stop' })
    expect(r.finish()).toBe('你好！')
  })
  it.each(['error', 'length'] as const)('discards a partial %s answer', (finishReason) => {
    const r = collectReply(new AbortController().signal)
    r.accept({ content: '半句' })
    expect(() => r.accept({ finishReason })).toThrow('完整')
    expect(r.finish).toThrow('完整')
  })
  it('discards a disconnected or cancelled draft even if content arrived', () => {
    const request = new AbortController()
    const partial = collectReply(request.signal)
    partial.accept({ content: '未完成' })
    expect(partial.finish).toThrow('完整')
    const late = collectReply(request.signal)
    late.accept({ content: '旧联系人', finishReason: 'stop' })
    request.abort()
    expect(late.finish).toThrow('完整')
  })
})
