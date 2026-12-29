// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reviewObservations } from './profile.ts'

const scope = { sessionId: 'room-1', speaker: 'member-2' }
const a = { ...scope, messageId: 1, quote: '先发清单' }
const b = { ...scope, messageId: 2, quote: '请列出配件' }
const c = { ...scope, messageId: 3, speaker: 'member-3', quote: '欢迎自提' }
const d = { ...scope, messageId: 4, sessionId: 'room-2', quote: '直接成交' }
const messages = [a, b, c, d].map(({ quote, ...id }) => ({ ...id, content: quote }))
const claim = { summary: '倾向先核对明细', citations: [a, b] }

test('shows an inference only with two distinct source messages and deduplicates it', () => {
  const results = reviewObservations(scope, messages, [claim, claim])
  assert.equal(results.length, 1)
  assert.equal(results[0].kind, 'inference')
  assert.equal(results[0].distinctMessages, 2)
  assert.deepEqual(results[0].citations, [a, b])
})

test('does not silently drop bad evidence from an otherwise supported claim', () => {
  for (const extra of [c, d, { ...a, quote: '先发清单再付款' }]) {
    assert.deepEqual(reviewObservations(scope, messages, [{ ...claim, citations: [a, b, extra] }]), [])
  }
})

test('rejects duplicate quotes, deleted source messages and ambiguous message ids', () => {
  assert.deepEqual(reviewObservations(scope, messages, [{ ...claim, citations: [a, a] }]), [])
  assert.deepEqual(reviewObservations(scope, messages.slice(1), [claim]), [])
  assert.deepEqual(reviewObservations(scope, [...messages, messages[0]], [claim]), [])
})
