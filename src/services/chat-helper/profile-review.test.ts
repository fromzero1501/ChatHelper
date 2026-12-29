// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { reviewedProfile, type ReviewDecision } from './profile-review'

const scope = { sessionId: 'chat-a', speaker: 'id-1' }
const citations = ['发一份清单', '配件请列一下'].map((quote, i) => ({ ...scope, messageId: i + 1, quote }))
const messages = citations.map(({ quote, ...rest }) => ({ ...rest, content: quote }))
const observation = { summary: '沟通偏好', citations }
const reject: ReviewDecision = { ...scope, observation, action: 'reject' }

describe('reviewed observations', () => {
  it('keeps a rejected claim hidden after rewording or reversing citations', () => {
    const updated = { summary: '不同表述', citations: [...citations].reverse() }
    expect(reviewedProfile(scope, messages, [updated], [reject])).toEqual([])
  })
  it('uses the most recent local decision, never another contact’s decision', () => {
    const correction: ReviewDecision = { ...reject, action: 'correct', correction: '只是在确认配件' }
    const other = { ...reject, speaker: 'id-2' }
    const result = reviewedProfile(scope, messages, [observation], [reject, correction, other])
    expect(result).toEqual([{ kind: 'correction', summary: correction.correction, citations }])
    expect(reviewedProfile(scope, messages, [observation], [correction, reject])).toEqual([])
  })
  it('drops stale observations if a source message was removed', () => {
    expect(reviewedProfile(scope, messages.slice(1), [observation], [])).toEqual([])
  })
})
