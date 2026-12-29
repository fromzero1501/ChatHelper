// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import test from 'node:test'
import { bindObservations, profileScope } from './profile-session.ts'
import { createReviewVault } from './review-vault.ts'
import { selectHistory } from './history.ts'

const pair = { sessionId: 'test', meId: 'self', otherId: '7' }
const quotes = ['需要清单', '要逐项核对']
const rows = selectHistory({
  ...pair,
  messages: quotes.map((content, i) => ({
    sessionId: pair.sessionId, senderId: pair.otherId, speaker: '同名', timestamp: i + 1, content, messageId: i + 1,
  })),
}).messages
const item = { summary: '希望核对', citations: quotes.map((quote, i) => ({ messageId: i + 1, quote })) }

test('an unselected quote, different participant, or changed text cannot become evidence', () => {
  assert.deepEqual(bindObservations(pair, rows, [1], [item]), [])
  assert.deepEqual(bindObservations({ ...pair, otherId: '8' }, rows, [1, 2], [item]), [])
  const edited = rows.map((row) => ({ ...row, content: '不同原文' }))
  assert.deepEqual(bindObservations(pair, edited, [1, 2], [item]), [])
})

test('manual decision follows verified quotes, not names, model wording, or a different contact', async () => {
  const records = new Map<string, string>()
  const vault = createReviewVault({
    getItem: (k) => records.get(k) ?? null,
    setItem: (k, value) => { records.set(k, value) },
    removeItem: (k) => { records.delete(k) },
  })
  const [observation] = bindObservations(pair, rows, [1, 2], [item])
  assert.ok(observation)
  const decision = { action: 'correct', correction: '仅本次确认规格' } as const
  await vault.save(pair, { ...profileScope(pair), observation, ...decision })
  assert.deepEqual(await vault.load(pair, { ...observation, summary: '修改后的模型措辞' }), decision)
  assert.equal(await vault.load({ ...pair, meId: 'different' }, observation), null)
  await vault.delete(pair, observation)
  assert.equal(records.size, 0)
})
