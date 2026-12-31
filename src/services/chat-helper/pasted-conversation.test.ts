// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import test from 'node:test'
import { selectHistory } from './history.ts'
import {
  MAX_PASTED_CHARS,
  MAX_PASTED_LINES,
  PastedConversationError,
  parsePastedConversation,
} from './pasted-conversation.ts'

function captureError(run: () => unknown): PastedConversationError {
  try {
    run()
  } catch (error) {
    assert.ok(error instanceof PastedConversationError)
    return error
  }
  assert.fail('expected PastedConversationError')
}

test('screenshot additions respect the entire pasted conversation before replacing it', async () => {
  const { appendPastedTranscript, MAX_PASTED_CHARS, MAX_PASTED_LINES } = await import('./pasted-conversation.ts')
  const extra = '对方：乙'
  const full = Array(MAX_PASTED_LINES).fill('我：甲').join('\n')
  assert.throws(() => appendPastedTranscript(full, extra), { kind: 'too_many_lines' })
  const prefix = '我：' + '甲'.repeat(MAX_PASTED_CHARS - '我：\n'.length - extra.length)
  assert.equal(appendPastedTranscript(prefix, extra).length, MAX_PASTED_CHARS)
  assert.throws(() => appendPastedTranscript(prefix + '甲', extra), { kind: 'too_long' })
  for (const end of ['\r', '\n', '\r\n', '\v', '\f', '\u2028', '\u2029']) {
    const current =
      Array(MAX_PASTED_LINES - 1)
        .fill('我：甲')
        .join(end) + end
    assert.equal(appendPastedTranscript(current, extra), current + extra)
  }
  assert.equal(appendPastedTranscript('', extra), extra)
  assert.equal(appendPastedTranscript('尚在校对', extra), `尚在校对\n${extra}`)
})

test('keeps speakers separate across pasted Unicode line and paragraph breaks', () => {
  const text = '对方：合成甲\u2028我：仅本人字样\u2029\r\n对方：合成乙\v我：垂直换行\f对方：分页后'
  const input = parsePastedConversation(text, 'fixture')
  const rows = input.messages.map(({ messageId, senderId, content }) => [messageId, senderId, content])
  assert.deepEqual(rows, [
    [1, input.otherId, '合成甲'],
    [2, input.meId, '仅本人字样'],
    [4, input.otherId, '合成乙'],
    [5, input.meId, '垂直换行'],
    [6, input.otherId, '分页后'],
  ])
  try {
    parsePastedConversation('对方：合成甲\u2029未标注身份', 'fixture')
    throw new Error('An unlabeled line must not inherit the previous speaker')
  } catch (error) {
    if (!(error instanceof PastedConversationError)) throw error
    assert.deepEqual(error.lineNumbers, [2])
  }
})

test('parses prefixed lines and keeps text after the colon intact', () => {
  const result = parsePastedConversation('我： 你好：明天见 \n对方：收到，没问题', 's-1')
  assert.deepEqual(result, {
    sessionId: 's-1',
    meId: 'self',
    manualEntry: true,
    otherId: 'peer',
    messages: [
      { sessionId: 's-1', messageId: 1, senderId: 'self', speaker: '我', timestamp: 1, content: ' 你好：明天见 ' },
      { sessionId: 's-1', messageId: 2, senderId: 'peer', speaker: '对方', timestamp: 2, content: '收到，没问题' },
    ],
  })
})

test('skips blank lines but keeps original line numbers', () => {
  const result = parsePastedConversation('我：第一句\r\n\r\n  \r\n对方：第二句\r\n我：第三句\r\n', 's-2')
  assert.deepEqual(
    result.messages.map((message) => ({
      messageId: message.messageId,
      timestamp: message.timestamp,
      content: message.content,
    })),
    [
      { messageId: 1, timestamp: 1, content: '第一句' },
      { messageId: 4, timestamp: 2, content: '第二句' },
      { messageId: 5, timestamp: 3, content: '第三句' },
    ]
  )
})

test('rejects malformed and empty lines by line number without exposing their text', () => {
  const secret = '私密内容-DO-NOT-ECHO'
  const error = captureError(() =>
    parsePastedConversation(`我：正常\n${secret}\n对方:半角冒号\n  我：缩进\n我：\n对方：正常结尾`, 's-3')
  )
  assert.equal(error.kind, 'invalid_lines')
  assert.deepEqual(error.lineNumbers, [2, 3, 4, 5])
  for (const fragment of ['私密内容', 'DO-NOT-ECHO', '半角冒号', '缩进']) {
    assert.equal(error.message.includes(fragment), false)
  }
  assert.match(error.message, /2, 3, 4, 5/)
})

test('reports invisible messages before preview without changing visible originals', () => {
  const error = captureError(() => parsePastedConversation('我：收到\n\n对方：\u200B\u2060\n我：\uFE0F', 's-4'))
  assert.equal(error.kind, 'invalid_lines')
  assert.deepEqual(error.lineNumbers, [3, 4])
  const visible = '\u200E收到 👩‍💻'
  const input = parsePastedConversation(`对方：${visible}`, 's-4')
  assert.equal(selectHistory(input).messages[0].content, visible)
})

test('rejects missing session id and reports size limits', () => {
  const blank = captureError(() => parsePastedConversation('我：a', '   '))
  assert.equal(blank.kind, 'invalid_session')
  assert.deepEqual(blank.lineNumbers, [])

  const longText = `我：${'a'.repeat(MAX_PASTED_CHARS - 2)}`
  assert.equal(longText.length, MAX_PASTED_CHARS)
  assert.equal(parsePastedConversation(longText, 's').messages[0].content?.length, MAX_PASTED_CHARS - 2)
  assert.equal(captureError(() => parsePastedConversation(`${longText}a`, 's')).kind, 'too_long')

  const atLineLimit = Array.from({ length: MAX_PASTED_LINES }, (_, index) => `我：${index}`).join('\n')
  assert.equal(parsePastedConversation(atLineLimit, 's').messages.length, MAX_PASTED_LINES)
  assert.equal(captureError(() => parsePastedConversation(`${atLineLimit}\n我：end`, 's')).kind, 'too_many_lines')
})

test('feeds history selection with generic identities in input order', () => {
  const input = parsePastedConversation('对方：先问一句\n我：先看清单\n\n对方：再核对配件', 's-4')
  const selection = selectHistory(input)
  assert.deepEqual(
    selection.messages.map(({ messageId, senderId, speaker, role, content }) => ({
      messageId,
      senderId,
      speaker,
      role,
      content,
    })),
    [
      { messageId: 1, senderId: 'peer', speaker: '对方', role: 'other', content: '先问一句' },
      { messageId: 2, senderId: 'self', speaker: '我', role: 'me', content: '先看清单' },
      { messageId: 4, senderId: 'peer', speaker: '对方', role: 'other', content: '再核对配件' },
    ]
  )
})

test('returns an empty message list for empty or blank input', () => {
  assert.deepEqual(parsePastedConversation('', 's-5'), {
    sessionId: 's-5',
    meId: 'self',
    manualEntry: true,
    otherId: 'peer',
    messages: [],
  })
  assert.deepEqual(parsePastedConversation('\n  \n', 's-5').messages, [])
})
