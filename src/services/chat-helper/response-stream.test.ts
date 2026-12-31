// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import test from 'node:test'
import { collectReply } from './response-stream.ts'

test('draft completion before copy keeps reasoning out and includes text in the final event', () => {
  const r = collectReply(new AbortController().signal)
  r.accept({ thinking: '分析过程' })
  r.accept({ content: '你好' })
  r.accept({ content: '！', finishReason: 'stop' })
  assert.equal(r.finish(), '你好！')
})

test('draft completion before copy discards a partial error or length answer', () => {
  for (const finishReason of ['error', 'length'] as const) {
    const r = collectReply(new AbortController().signal)
    r.accept({ content: '半句' })
    assert.throws(() => r.accept({ finishReason }), /完整/, finishReason)
    assert.throws(() => r.finish(), /完整/, finishReason)
  }
})

test('draft completion before copy discards a disconnected or cancelled draft even if content arrived', () => {
  const request = new AbortController()
  const partial = collectReply(request.signal)
  partial.accept({ content: '未完成' })
  assert.throws(() => partial.finish(), /完整/)
  const late = collectReply(request.signal)
  late.accept({ content: '旧联系人', finishReason: 'stop' })
  request.abort()
  assert.throws(() => late.finish(), /完整/)
})
