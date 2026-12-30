// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import test from 'node:test'
import { materializeProfile, profileScope, profileSources } from './profile-session.ts'
import { selectHistory } from './history.ts'

const target = { sessionId: 'a', meId: 1, otherId: 2 }
const rows = selectHistory({
  ...target,
  messages: [2, 1, 2, 3].map((senderId, index) => ({
    sessionId: 'a', speaker: '同名', senderId, messageId: index + 1,
    timestamp: index + 1, content: ['列出配件', '我稍后发', '再核对清单', '其他人'][index],
  })),
}).messages

test('带无署名引用的行不能充当对方本人的原话依据', () => {
  const mixed = rows.map((row) => row.messageId === 1 ? { ...row, content: '> 他人的话\n列出配件' } : row)
  assert.deepEqual(profileSources(target, mixed).map((row) => row.messageId), [3])
})

test('only the stable target identity can supply profile evidence', () => {
  const sources = profileSources(target, rows)
  assert.deepEqual(sources.map((s) => s.messageId), [1, 3])
  assert.ok(sources.every((s) => s.speaker !== '同名'))
  const citations = sources.map(({ content, ...id }) => ({ ...id, quote: content }))
  const observation = { summary: '两次提出核对要求', citations }
  const result = materializeProfile(target, rows, [observation], [])
  assert.equal(result.length, 1)
  assert.deepEqual(materializeProfile({ ...target, otherId: 3 }, rows, [observation], []), [])
  assert.deepEqual(materializeProfile(target, rows.slice(1), [observation], []), [])
})

test('a repeated id from another speaker invalidates that message, not the whole chat', () => {
  const collision = { ...rows[1], messageId: 1 }
  assert.deepEqual(profileSources(target, [...rows, collision]).map((s) => s.messageId), [3])
  assert.throws(() => profileScope({ ...target, otherId: '1' }))
  assert.throws(() => profileScope({ ...target, meId: '' }))
})
