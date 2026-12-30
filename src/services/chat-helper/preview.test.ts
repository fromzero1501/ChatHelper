// SPDX-License-Identifier: AGPL-3.0-only
import { parsePastedConversation } from './pasted-conversation.ts'
import { buildStyleHints } from './style-hints.ts'
import { selectHistory } from './history.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { hasInlineQuote, approvedExcerpts, makeLocalPreview } from './preview.ts'

const target = { sessionId: 'chat', meId: 'me', otherId: 'seller' }
const input = {
  ...target,
  messages: ['me', 'seller', 'unknown', 'seller'].map((senderId, i) => ({
    sessionId: 'chat', senderId, speaker: '同名联系人', messageId: i + 1, timestamp: i + 1,
    content: ['请问价格', '可以自提', '其他人私信', '稍后联系'][i],
  })),
}

test('区分会连同回复分享的引用前缀和普通消息', () => {
  assert.equal(hasInlineQuote('> 联系人: 原话\n我的回复'), true)
  assert.equal(hasInlineQuote('  > 联系人：原话\r\n我的回复'), true)
  assert.equal(hasInlineQuote('明天 10:00 见\n带上清单'), false)
  assert.equal(hasInlineQuote('价格 > 100 元\n请确认'), false)
  assert.equal(hasInlineQuote('> 100 元'), false)
})

test('手工标注的本人原话仍可引用，但不会形成风格摘要', () => {
  const text = Array.from({ length: 7 }, (_, i) => `我：明天见吧${i}！`).concat('对方：几点见？').join('\n')
  const input = parsePastedConversation(text, 'fixture')
  const selection = selectHistory(input)
  const preview = makeLocalPreview({ ...input, ...selection })
  assert.equal(preview.ownCount, 7)
  assert.equal(preview.otherCount, 1)
  assert.equal(preview.messages[0]?.content, '明天见吧0！')
  assert.deepEqual(buildStyleHints(preview.style), [])
})

test('无署名引用保留完整原文，但不能凑足本人风格样本', () => {
  const content = '> 明天方便吗？\n下午可以。'
  assert.equal(hasInlineQuote(content), true)
  assert.equal(hasInlineQuote('> 原话第一行\r\n原话第二行\r\n我的回复'), true)
  assert.equal(hasInlineQuote('>  \n我的回复'), false)
  assert.equal(hasInlineQuote('>100 元\n请确认'), false)
  const messages = [content, '明天见！', '下午见！', '好的！', '可以！'].map((text, index) => ({
    sessionId: 'fixture',
    messageId: index + 1,
    senderId: 'self',
    speaker: '我',
    timestamp: index + 1,
    content: text,
  }))
  const input = { sessionId: 'fixture', meId: 'self', otherId: 'peer', messages }
  const preview = makeLocalPreview(input)
  assert.equal(preview.messages[0]?.content, content)
  assert.deepEqual(buildStyleHints(preview.style), [])
})

test('内嵌引用整行保留在预览，但不凑足风格样本门槛', () => {
  const text = Array.from({ length: 5 }, (_, i) => `我：明天见吧${i}！`).join('\n')
  const { sessionId, meId, otherId, messages } = parsePastedConversation(text, 'fixture')
  const input = { sessionId, meId, otherId, messages }
  assert.ok(buildStyleHints(makeLocalPreview(input).style).length > 0)
  const content = '> 对方: 请说明配件\n明天答复'
  const rows = messages.map((row, i) => (i === 0 ? { ...row, content } : row))
  const preview = makeLocalPreview({ ...input, messages: rows })
  assert.equal(preview.messages[0]?.content, content)
  assert.deepEqual(buildStyleHints(preview.style), [])
})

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
