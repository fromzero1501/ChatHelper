// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import test from 'node:test'
import { bindObservations, materializeProfile, profileScope, profileSources } from './profile-session.ts'
import { selectHistory } from './history.ts'

const target = { sessionId: 'a', meId: 1, otherId: 2 }
const rows = selectHistory({
  ...target,
  messages: [2, 1, 2, 3].map((senderId, index) => ({
    sessionId: 'a', speaker: '同名', senderId, messageId: index + 1,
    timestamp: index + 1, content: ['列出配件', '我稍后发', '再核对清单', '其他人'][index],
  })),
}).messages

test('转发和引用不能凑足人物分析所需的两条原话', () => {
  const observation = {
    summary: '希望核对物品',
    citations: [
      { messageId: 1, quote: '列出配件' },
      { messageId: 3, quote: '再核对清单' },
    ],
  }
  const analyze = (content: string) => {
    const selection = rows.map((row) => (row.messageId === 1 ? { ...row, content } : row))
    return bindObservations(target, selection, [1, 3], [observation])
  }
  for (const content of [
    '[转发] 小林：列出配件',
    '[引用] 小林：列出配件',
    '[聊天记录]\n小林：列出配件',
    '＞ 列出配件\n我再看看',
    '引用：小林：列出配件\n我再看看',
    '我再看看\n>小林：列出配件',
  ]) {
    assert.deepEqual(analyze(content), [], content)
  }
  assert.equal(analyze('请先列出配件，不要转发').length, 1)
})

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
