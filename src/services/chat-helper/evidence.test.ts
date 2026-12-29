// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import test from 'node:test'
import { verifyEvidence, type EvidenceCitation, type EvidenceMessage } from './evidence.ts'

const messages: EvidenceMessage[] = [
  { sessionId: 's-a', speaker: '林岚', messageId: 11, content: '明天上午十点在门口等你一起出发' },
  { sessionId: 's-a', speaker: '周野', messageId: 12, content: '前面的话。关键原话在这里。后面还有' },
  { sessionId: 's-b', speaker: '林岚', messageId: 11, content: '另一个会话里的同名编号消息' },
]

const citation: EvidenceCitation = {
  sessionId: 's-a',
  speaker: '林岚',
  messageId: 11,
  quote: '明天上午十点在门口等你一起出发',
}

test('accepts a quote only when session, speaker, message id, and full text all match', () => {
  const result = verifyEvidence(citation, messages)
  assert.equal(result.ok, true)
  if (result.ok) assert.equal(result.message.messageId, 11)

  assert.equal(
    verifyEvidence({ ...citation, speaker: '周野', messageId: 12, quote: '关键原话在这里' }, messages).ok,
    true
  )
})

test('rejects duplicate session and message ids instead of preferring the matching row', () => {
  const duplicated = [...messages, { ...messages[0], content: '另一条同编号消息' }]
  assert.deepEqual(verifyEvidence(citation, duplicated), { ok: false, reason: 'ambiguous_message' })
})

test('does not verify a citation when the speaker, session, or message id names another target', () => {
  assert.deepEqual(verifyEvidence({ ...citation, speaker: '周野' }, messages), {
    ok: false,
    reason: 'speaker_mismatch',
  })
  assert.deepEqual(verifyEvidence({ ...citation, sessionId: 's-b' }, messages), {
    ok: false,
    reason: 'quote_mismatch',
  })
  assert.deepEqual(verifyEvidence({ ...citation, messageId: 99 }, messages), {
    ok: false,
    reason: 'message_not_found',
  })
})

test('rejects quotes sharing only the first ten characters or adding invented text', () => {
  const firstTen = citation.quote.slice(0, 10)
  assert.equal(firstTen, '明天上午十点在门口等')
  assert.deepEqual(verifyEvidence({ ...citation, quote: `${firstTen}我改主意了` }, messages), {
    ok: false,
    reason: 'quote_mismatch',
  })
  assert.deepEqual(verifyEvidence({ ...citation, quote: '明天上午十点在门口等我一起出发' }, messages), {
    ok: false,
    reason: 'quote_mismatch',
  })
  assert.deepEqual(verifyEvidence({ ...citation, quote: `${citation.quote}，还带了礼物` }, messages), {
    ok: false,
    reason: 'quote_mismatch',
  })
})

test('rejects non-contiguous text, cross-message stitching, and whitespace rewrites', () => {
  assert.deepEqual(
    verifyEvidence({ ...citation, speaker: '周野', messageId: 12, quote: '前面的话。后面还有' }, messages),
    { ok: false, reason: 'quote_mismatch' }
  )
  assert.deepEqual(verifyEvidence({ ...citation, quote: '明天上午十点在门口等你一起出发前面的话。' }, messages), {
    ok: false,
    reason: 'quote_mismatch',
  })

  const lineBreak: EvidenceMessage = {
    sessionId: 's-c',
    speaker: '林岚',
    messageId: 21,
    content: '你好\n明天见',
  }
  const lineBreakCitation: EvidenceCitation = {
    sessionId: 's-c',
    speaker: '林岚',
    messageId: 21,
    quote: '你好\n明天见',
  }
  assert.equal(verifyEvidence(lineBreakCitation, [lineBreak]).ok, true)
  assert.deepEqual(verifyEvidence({ ...lineBreakCitation, quote: '你好 明天见' }, [lineBreak]), {
    ok: false,
    reason: 'quote_mismatch',
  })
})

test('rejects missing message content, blank quotes, and incomplete citation identity', () => {
  const withoutContent: EvidenceMessage = { sessionId: 's-c', speaker: '林岚', messageId: 22, content: null }
  assert.deepEqual(
    verifyEvidence({ sessionId: 's-c', speaker: '林岚', messageId: 22, quote: '任意原话' }, [withoutContent]),
    { ok: false, reason: 'quote_mismatch' }
  )

  const invalid: EvidenceCitation[] = [
    { ...citation, quote: '' },
    { ...citation, quote: '   ' },
    { ...citation, sessionId: '' },
    { ...citation, speaker: ' ' },
    { ...citation, messageId: Number.NaN },
  ]
  for (const item of invalid) {
    assert.deepEqual(verifyEvidence(item, messages), { ok: false, reason: 'invalid_citation' })
  }
})
