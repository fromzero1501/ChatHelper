// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import test from 'node:test'
import { approvedExcerpts, makeLocalPreview } from './preview.ts'

const target = { sessionId: 'chat', meId: 'me', otherId: 'seller' }
const input = {
  ...target,
  messages: ['me', 'seller', 'unknown', 'seller'].map((senderId, i) => ({
    sessionId: 'chat', senderId, speaker: '同名联系人', messageId: i + 1, timestamp: i + 1,
    content: ['请问价格', '可以自提', '其他人私信', '稍后联系'][i],
  })),
}

test('nothing leaves the local preview without an exact selection', () => {
  const preview = makeLocalPreview(input)
  assert.equal(preview.ownCount, 1)
  assert.equal(preview.otherCount, 2)
  assert.equal(preview.style.status, 'insufficient')
  assert.deepEqual(approvedExcerpts(input, { ...target, approved: [] }), [])
  const approved = [preview.messages[1], preview.messages[0]]
  assert.deepEqual(approvedExcerpts(input, { ...target, approved }), [
    { role: 'me', content: '请问价格' }, { role: 'other', content: '可以自提' },
  ])
})

test('switching people or editing or deleting a source invalidates the entire approval', () => {
  const approved = makeLocalPreview(input).messages.slice(0, 2)
  const consent = { ...target, approved }
  assert.deepEqual(approvedExcerpts(input, { ...consent, otherId: 'elsewhere' }), [])
  assert.deepEqual(approvedExcerpts(input, { ...consent, sessionId: 'another' }), [])
  assert.deepEqual(approvedExcerpts(input, { ...consent, approved: [...approved, approved[0]] }), [])
  assert.deepEqual(approvedExcerpts({ ...input, messages: input.messages.slice(1) }, consent), [])
  const updated = [{ ...input.messages[0], content: '后来编辑' }, ...input.messages.slice(1)]
  assert.deepEqual(approvedExcerpts({ ...input, messages: updated }, consent), [])
})
