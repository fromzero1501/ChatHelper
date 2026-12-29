// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import test from 'node:test'
import { selectHistory, type HistoryMessage } from './history.ts'

const base = { sessionId: 's-a', meId: 'u-me', otherId: 'u-other' }

function row(overrides: Partial<HistoryMessage> & Pick<HistoryMessage, 'messageId'>): HistoryMessage {
  return {
    sessionId: 's-a',
    senderId: 'u-other',
    speaker: '对方',
    timestamp: 100,
    content: '内容',
    ...overrides,
  }
}

test('keeps only identified messages from the target session sent by me or the counterpart', () => {
  const result = selectHistory({
    ...base,
    messages: [
      row({ messageId: 1, senderId: 'u-me', speaker: '我', timestamp: 100, content: '我发的' }),
      row({ messageId: 2, senderId: 'u-other', speaker: '对方', timestamp: 101, content: '对方发的' }),
      // Same display name as the counterpart but a different stable sender id.
      row({ messageId: 3, senderId: 'u-other-imposter', speaker: '对方', timestamp: 102, content: '同名不同人' }),
      row({ messageId: 4, sessionId: 's-b', speaker: '对方', timestamp: 103, content: '另一个会话' }),
      row({ messageId: 5, senderId: 'u-group-member', speaker: '对方', timestamp: 104, content: '群里的其他人' }),
      row({ messageId: 6, sessionId: '', timestamp: 105, content: '缺会话标识' }),
      row({ messageId: 7, senderId: '  ', timestamp: 106, content: '缺发送者标识' }),
      row({ messageId: undefined as unknown as number, timestamp: 107, content: '缺消息标识' }),
      row({ messageId: Number.NaN, timestamp: 108, content: '非法消息标识' }),
      row({ messageId: 9, speaker: ' ', timestamp: 109, content: '缺发言人' }),
      row({ messageId: 10, content: '   ', timestamp: 110 }),
      row({ messageId: 11, timestamp: Number.NaN, content: '缺时间' }),
    ],
  })

  assert.deepEqual(
    result.messages.map((message) => ({ id: message.messageId, role: message.role, content: message.content })),
    [
      { id: 1, role: 'me', content: '我发的' },
      { id: 2, role: 'other', content: '对方发的' },
    ]
  )
  assert.deepEqual(result.recent.map((message) => message.messageId), [1, 2])
})

test('distinguishes me and the counterpart by sender id even when names match', () => {
  const result = selectHistory({
    ...base,
    messages: [
      row({ messageId: 1, senderId: 'u-me', speaker: '阿明', timestamp: 10, content: '我这边可以' }),
      row({ messageId: 2, senderId: 'u-other', speaker: '阿明', timestamp: 11, content: '对方也这么说' }),
      row({ messageId: 3, senderId: 'u-other-2', speaker: '阿明', timestamp: 12, content: '第三个人同名' }),
    ],
  })

  assert.deepEqual(
    result.messages.map((message) => [message.messageId, message.role, message.senderId, message.speaker]),
    [
      [1, 'me', 'u-me', '阿明'],
      [2, 'other', 'u-other', '阿明'],
    ]
  )
})

test('sorts eligible messages chronologically and takes the latest recent messages', () => {
  const result = selectHistory({
    ...base,
    recentLimit: 2,
    messages: [
      row({ messageId: 3, timestamp: 300, content: '第三' }),
      row({ messageId: 1, timestamp: 100, content: '第一' }),
      row({ messageId: 2, timestamp: 200, content: '第二' }),
    ],
  })

  assert.deepEqual(result.recent.map((message) => message.messageId), [2, 3])
  assert.deepEqual(result.messages.map((message) => message.messageId), [2, 3])
})

test('selects related messages by keyword and merges them in chronological order', () => {
  const result = selectHistory({
    ...base,
    recentLimit: 2,
    relatedLimit: 2,
    keywords: ['5400', '预算'],
    messages: [
      row({ messageId: 1, timestamp: 10, content: '预算上限 5400 元' }),
      row({ messageId: 2, senderId: 'u-me', timestamp: 20, content: '今天天气不错' }),
      row({ messageId: 3, senderId: 'u-me', timestamp: 30, content: '那就按 5400 来' }),
      row({ messageId: 4, timestamp: 40, content: '好的' }),
      row({ messageId: 5, timestamp: 50, content: '预算还是不够' }),
      row({ messageId: 6, senderId: 'u-me', timestamp: 60, content: '晚安' }),
      row({ messageId: 7, sessionId: 's-b', timestamp: 70, content: '别的会话也提到 5400' }),
    ],
  })

  assert.deepEqual(result.recent.map((message) => message.messageId), [5, 6])
  assert.deepEqual(result.related.map((message) => message.messageId), [3, 5])
  assert.deepEqual(result.messages.map((message) => message.messageId), [3, 5, 6])
  assert.deepEqual(result.messages.map((message) => message.matches), [['related'], ['recent', 'related'], ['recent']])
})

test('matches keywords ignoring case and full-width forms without rewriting the original text', () => {
  const original = '  Limit ５４００ 元，\n可以再谈。'
  const result = selectHistory({
    ...base,
    recentLimit: 0,
    relatedLimit: 5,
    keywords: ['LIMIT 5400'],
    messages: [
      row({ messageId: 1, timestamp: 10, content: original }),
      row({ messageId: 2, timestamp: 20, content: '无关内容' }),
    ],
  })

  assert.equal(result.messages.length, 1)
  assert.equal(result.messages[0].content, original)
  assert.equal(result.messages[0].messageId, 1)
  assert.equal(result.messages[0].sessionId, 's-a')
  assert.equal(result.messages[0].speaker, '对方')
  assert.deepEqual(result.recent, [])
})

test('drops ambiguous duplicate message ids instead of citing either copy', () => {
  const result = selectHistory({
    ...base,
    keywords: ['重复'],
    messages: [
      row({ messageId: 1, timestamp: 10, content: '重复的原话' }),
      row({ messageId: 1, timestamp: 11, content: '重复但不同内容' }),
      row({ messageId: 2, timestamp: 12, content: '唯一消息' }),
    ],
  })

  assert.deepEqual(result.messages.map((message) => message.messageId), [2])
  assert.deepEqual(result.related, [])
})

test('keeps empty related results when keywords are blank or limits are zero', () => {
  const messages = [row({ messageId: 1, timestamp: 10, content: '提到预算' })]
  const blank = selectHistory({ ...base, keywords: ['  ', ''], relatedLimit: 0, messages })
  assert.deepEqual(blank.related, [])
  assert.deepEqual(blank.messages.map((message) => message.messageId), [1])

  const zeroRecent = selectHistory({ ...base, recentLimit: 0, messages })
  assert.deepEqual(zeroRecent.recent, [])
  assert.deepEqual(zeroRecent.messages, [])
})

test('rejects invalid selection configuration', () => {
  const messages = [row({ messageId: 1 })]
  assert.throws(() => selectHistory({ ...base, sessionId: '  ', messages }), /sessionId/)
  assert.throws(() => selectHistory({ ...base, meId: '', messages }), /meId and otherId/)
  assert.throws(() => selectHistory({ ...base, meId: 'u-same', otherId: 'u-same', messages }), /must differ/)
  assert.throws(() => selectHistory({ ...base, recentLimit: -1, messages }), /recentLimit/)
  assert.throws(() => selectHistory({ ...base, relatedLimit: 1.5, messages }), /relatedLimit/)
})
