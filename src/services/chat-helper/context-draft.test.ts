// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  draftWithHistory,
  sharingSummary,
  observeSelected,
  hasIndependentSources,
  hasPrivateAnalysisContent,
} from './context-draft.ts'
import { makeLocalPreview } from './preview.ts'

const ids = { sessionId: 'hidden-session', otherId: 'hidden-peer', meId: 'hidden-owner' }
const input = {
  ...ids,
  messages: ['不应进入请求', '先看清单', '知道了', '再核对配件'].map((content, i) => ({
    sessionId: ids.sessionId,
    senderId: i % 2 ? ids.otherId : ids.meId,
    speaker: '同名',
    timestamp: i + 1,
    messageId: i + 10,
    content,
  })),
}
const approved = makeLocalPreview(input).messages.slice(1)
const context = { input, consent: { ...ids, approved }, useStyle: false }
const signal = new AbortController().signal
const brief = { mode: 'auto', goal: '谈价', incoming: '还在吗' } as const

test('draft includes only authorized rows, with neither real identifiers nor private limits', () => {
  const request = draftWithHistory(brief, signal, context)
  assert.doesNotMatch(request.user, /hidden-|不应进入请求|同名/)
  assert.deepEqual(
    JSON.parse(request.user).history.map((x: { role: string }) => x.role),
    ['other', 'me', 'other']
  )
  assert.throws(() => draftWithHistory({ ...brief, limits: '清单' }, signal, context), /私密/)
})

test('profile request sends only counterpart text and maps temporary evidence numbers back to originals', async () => {
  const result = await observeSelected(
    context,
    async ({ user }) => {
      assert.doesNotMatch(user, /hidden-|不应进入请求|知道了|同名/)
      assert.deepEqual(
        JSON.parse(user).messages.map((x: { messageId: number }) => x.messageId),
        [1, 2]
      )
      return JSON.stringify({
        observations: [
          {
            summary: '希望核对细节',
            citations: [
              { messageId: 1, quote: '先看清单' },
              { messageId: 2, quote: '再核对配件' },
            ],
          },
          {
            summary: '无依据',
            citations: [
              { messageId: 1, quote: '一定成交' },
              { messageId: 2, quote: '再核对配件' },
            ],
          },
        ],
      })
    },
    signal
  )
  assert.equal(result.length, 1)
  assert.deepEqual(
    result[0].citations.map((x) => x.messageId),
    [11, 13]
  )
})

test('转发不能凑足本人风格样本，数值比较仍是双方的原话', () => {
  for (const [content, original] of [
    ['[转发] 小林：下午见', false],
    ['转发：小林：下午见', false],
    ['转发 ：小林：下午见', false],
    ['引用 : 小林：下午见', false],
    ['[ 转发 ] 小林：下午见', false],
    ['【　引用　】小林：下午见', false],
    ['引用 这一段之前先确认', true],
    ['合并转发:小林：下午见', false],
    ['转发给同事前先确认', true],
    ['[回复] 小林：下午见', false],
    ['先看看\v[回复] 小林：下午见', false],
    ['先看看\f【引用】小林：下午见', false],
    ['先看看\v普通消息', true],
    ['好的\n【回\u200B复】小林：下午见', false],
    ['［回复］小林：下午见', false],
    ['[回复时间] 明天', true],
    ['我会回复你', true],
    ['［转发］小林：下午见', false],
    ['＞＝１０．５０％', true],
    ['＞ １００元\n我再考虑一下', false],
    ['＞①', false],
    ['\uFE0F[转发] 小林：下午见', false],
    ['【引\u034F用】小林：下午见', false],
    ['【引\u2800用】小林：下午见', false],
    ['[转\u0000发]小林：下午见', false],
    ['⠓\u2800⠊', true],
    ['\uFE0F> 小林：下午见\n我再看看', false],
    ['\uFE0F> 100 元', true],
    ['收到，❤️', true],
    ['\u200e[转发] 小林：下午见', false],
    ['我先核实\n\u2067> 小林：下午见\u2069', false],
    ['\u200e明天见，👩‍💻', true],
    ['我先核实\n【引用】小林：下午见', false],
    ['我先核实\n＞ 小林：下午见', false],
    ['> 100 元\n我不同意', false],
    ['＞ 15%\r\n还要再谈', false],
    ['> 100 元', true],
    ['>100 元\n请确认', true],
    ['先核实，不要转发', true],
  ] as const) {
    const messages = Array.from({ length: 6 }, (_, i) => ({
      ...input.messages[0],
      senderId: i === 5 ? ids.otherId : ids.meId,
      messageId: i + 1,
      timestamp: i + 1,
      content: i < 4 ? `普通发言${i}` : content,
    }))
    const preview = makeLocalPreview({ ...ids, messages })
    const summary = sharingSummary(preview.messages)
    assert.equal(preview.style.status, original ? 'ready' : 'insufficient', content)
    assert.equal(summary.analysis.count, original ? 1 : 0, content)
    assert.equal(summary.reply.count, 6)
    assert.equal(preview.messages.at(-1)?.content, content)
  }
})

test('纯不可见消息不能凑足风格样本，但可见格式符原文仍保留', () => {
  for (const content of ['\u200b', ' \u2066\u2069 ', '\u00ad', '\ufe0f', '\u200d', '\u2800']) {
    const messages = Array.from({ length: 6 }, (_, i) => ({
      ...input.messages[0],
      senderId: i === 5 ? ids.otherId : ids.meId,
      messageId: i + 1,
      timestamp: i + 1,
      content: i < 4 ? `普通发言${i}` : i === 4 ? content : '对方消息',
    }))
    const preview = makeLocalPreview({ ...ids, messages })
    assert.equal(preview.style.status, 'insufficient', content)
    assert.equal(preview.messages.length, 5, content)
    assert.equal(
      preview.messages.some((row) => row.content === content),
      false,
      content
    )
  }

  const visible = '\u200e明天见，👩‍💻'
  const messages = Array.from({ length: 6 }, (_, i) => ({
    ...input.messages[0],
    senderId: i === 5 ? ids.otherId : ids.meId,
    messageId: i + 1,
    timestamp: i + 1,
    content: i < 4 ? `普通发言${i}` : i === 4 ? visible : '对方消息',
  }))
  const preview = makeLocalPreview({ ...ids, messages })
  assert.equal(preview.style.status, 'ready')
  assert.equal(preview.messages.at(-2)?.content, visible)
})

test('quoted lines never become profile or style samples across line endings', () => {
  for (const separator of ['\n', '\r\n', '\r', '\u2028', '\u2029']) {
    const quoted = `> 第三人: 这段是他人的话${separator}我再看看`
    const messages = Array.from({ length: 6 }, (_, i) => ({
      ...input.messages[0],
      senderId: i === 5 ? ids.otherId : ids.meId,
      messageId: i + 1,
      timestamp: i + 1,
      content: i < 4 ? `普通发言${i}` : quoted,
    }))
    const preview = makeLocalPreview({ ...ids, messages })
    assert.equal(preview.style.status, 'insufficient')
    assert.equal(sharingSummary(preview.messages).analysis.count, 0)
    assert.equal(sharingSummary(preview.messages).reply.count, 6)
    assert.equal(preview.messages.at(-1)?.content, quoted)
  }
})

test('引用整行可用于已授权回复，但不会被当成对方本人的分析依据', async () => {
  const content = '> 第三人: 这段是他人的话\n我再看看'
  const messages = [...input.messages, { ...input.messages[1], messageId: 14, timestamp: 5, content }]
  const mixed = { ...input, messages }
  const chosen = makeLocalPreview(mixed).messages.slice(1)
  const selected = { ...context, input: mixed, consent: { ...ids, approved: chosen } }
  const summary = sharingSummary(chosen)
  assert.equal(summary.reply.count, 4)
  assert.equal(summary.analysis.count, 2)
  assert.equal(summary.analysis.characters, '先看清单再核对配件'.length)
  assert.equal(JSON.parse(draftWithHistory(brief, signal, selected).user).history.at(-1).content, content)
  const result = await observeSelected(
    selected,
    async ({ user }) => {
      assert.doesNotMatch(user, /第三人|他人的话|我再看看/)
      assert.deepEqual(
        JSON.parse(user).messages.map((row: { messageId: number }) => row.messageId),
        [1, 2]
      )
      return JSON.stringify({
        observations: [
          {
            summary: '希望核对细节',
            citations: [
              { messageId: 1, quote: '先看清单' },
              { messageId: 2, quote: '再核对配件' },
            ],
          },
        ],
      })
    },
    signal
  )
  assert.deepEqual(
    result[0].citations.map((item) => item.messageId),
    [11, 13]
  )
  const pair = { ...selected, consent: { ...ids, approved: chosen.slice(-2) } }
  let calls = 0
  await assert.rejects(
    observeSelected(
      pair,
      async () => {
        calls++
        return ''
      },
      signal
    ),
    /两条/
  )
  assert.equal(calls, 0)
})

test('repeated counterpart text alone stays local without changing approved reply history', async () => {
  const messages = ['先发清单', '  先发\u200b清单  ', '请补充清单里的数量'].map((content, i) => ({
    sessionId: ids.sessionId,
    messageId: i + 11,
    senderId: ids.otherId,
    speaker: '对方',
    timestamp: i + 1,
    content,
  }))
  const input = { ...ids, messages }
  const rows = makeLocalPreview(input).messages
  const approved = rows.slice(0, 2)
  const repeated = { input, consent: { ...ids, approved }, useStyle: false }
  let calls = 0
  assert.equal(hasIndependentSources(approved), false)
  for (const spacer of ['\u2800', '\u0000', '\u2063', '\uFE0F']) {
    const copy = { ...approved[1], content: `先发${spacer}清单` }
    assert.equal(hasIndependentSources([approved[0], copy]), false)
  }
  await assert.rejects(
    observeSelected(
      repeated,
      async () => {
        calls++
        return ''
      },
      signal
    ),
    /两条内容不同/
  )
  assert.equal(calls, 0)
  const history = JSON.parse(draftWithHistory(brief, signal, repeated).user).history
  assert.equal(history.length, 2)
  assert.equal(history[1].content, messages[1].content)
  assert.equal(hasIndependentSources(rows), true)
  const selected = { ...repeated, consent: { ...ids, approved: rows } }
  const result = await observeSelected(
    selected,
    async ({ user }) => {
      const sent = JSON.parse(user).messages
      assert.equal(sent.length, 3)
      return JSON.stringify({
        observations: [
          {
            summary: '希望收到清单',
            citations: [
              { messageId: 2, quote: '清单' },
              { messageId: 3, quote: '清单' },
            ],
          },
        ],
      })
    },
    signal
  )
  assert.deepEqual(
    result[0].citations.map((entry) => entry.messageId),
    [12, 13]
  )
})

test('does not invoke the provider without sufficient explicitly selected source material', async () => {
  let calls = 0
  const insufficient = { ...context, consent: { ...ids, approved: approved.slice(0, 1) } }
  await assert.rejects(
    observeSelected(
      insufficient,
      async () => {
        calls++
        return ''
      },
      signal
    ),
    /两条/
  )
  assert.equal(calls, 0)
})

test('a long personal message cannot block analysis or enter the peer-only request', async () => {
  const scope = { sessionId: 'scope-only', meId: 'self', otherId: 'peer' }
  const messages = ['先看配件', '再确认时间', '本机内容'.repeat(3001)].map((content, index) => ({
    sessionId: scope.sessionId,
    messageId: index + 1,
    timestamp: index + 1,
    content,
    senderId: index === 2 ? 'self' : 'peer',
    speaker: '同名',
  }))
  const selected = {
    input: { ...scope, messages },
    consent: { ...scope, approved: messages },
    useStyle: false,
  }
  const signal = new AbortController().signal
  assert.throws(() => draftWithHistory({ mode: 'auto', incoming: '行吗', goal: '' }, signal, selected))
  let shared = false
  await observeSelected(
    selected,
    async (request) => {
      assert.doesNotMatch(request.user, /本机内容/)
      assert.match(request.user, /先看配件/)
      assert.match(request.user, /再确认时间/)
      shared = true
      return JSON.stringify({ observations: [] })
    },
    signal
  )
  assert.equal(shared, true)
})

test('analysis warns only about private material that would reach the model', () => {
  const rows = [...approved, { role: 'other' as const, content: '> 第三人: 另一个报价\n收到' }]
  assert.equal(hasPrivateAnalysisContent(rows, '清单'), true)
  assert.equal(hasPrivateAnalysisContent(rows, '知道了'), false)
  assert.equal(hasPrivateAnalysisContent(rows, '另一个报价'), false)
  assert.equal(hasPrivateAnalysisContent(rows, '不应进入请求'), false)
  assert.equal(hasPrivateAnalysisContent(rows, ''), false)
  assert.equal(hasPrivateAnalysisContent([], '清单'), false)
})

test('sharing preview distinguishes exact limits and an empty selection', () => {
  const rows = Array.from({ length: 30 }, () => ({ role: 'other' as const, content: '字'.repeat(400) }))
  assert.equal(sharingSummary(rows).analysis.tooLarge, false)
  const extra = sharingSummary([...rows, { role: 'me', content: '字' }])
  assert.equal(extra.reply.tooLarge, true)
  assert.equal(extra.analysis.tooLarge, false)
  assert.equal(extra.analysis.characters, 12000)
  assert.equal(sharingSummary([]).reply.count, 0)
})
