// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import test from 'node:test'
import { reviewedProfile, type ReviewDecision } from './profile-review.ts'

const scope = { sessionId: 'chat-a', speaker: 'id-1' }
const citations = ['发一份清单', '配件请列一下'].map((quote, i) => ({ ...scope, messageId: i + 1, quote }))
const messages = citations.map(({ quote, ...rest }) => ({ ...rest, content: quote }))
const observation = { summary: '沟通偏好', citations }
const reject: ReviewDecision = { ...scope, observation, action: 'reject' }

test('reviewed observations keeps a rejected claim hidden after rewording or reversing citations', () => {
  const updated = { summary: '不同表述', citations: [...citations].reverse() }
  assert.deepEqual(reviewedProfile(scope, messages, [updated], [reject]), [])
})

test('reviewed observations uses the most recent local decision, never another contact’s decision', () => {
  const correction: ReviewDecision = { ...reject, action: 'correct', correction: '只是在确认配件' }
  const other = { ...reject, speaker: 'id-2' }
  const result = reviewedProfile(scope, messages, [observation], [reject, correction, other])
  assert.deepEqual(result, [{ kind: 'correction', summary: correction.correction, citations }])
  assert.deepEqual(reviewedProfile(scope, messages, [observation], [correction, reject]), [])
})

test('reviewed observations drops stale observations if a source message was removed', () => {
  assert.deepEqual(reviewedProfile(scope, messages.slice(1), [observation], []), [])
})
