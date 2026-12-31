// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import type { SelectedHistoryMessage } from './history.ts'
import { buildObservationRequest, parseObservationResponse } from './observation-request.ts'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context)
    }
    return nextResolve(specifier, context)
  },
})

const { reviewObservations } = await import('./profile.ts')

function row(
  overrides: Partial<SelectedHistoryMessage> & Pick<SelectedHistoryMessage, 'messageId'>
): SelectedHistoryMessage {
  const { messageId, ...rest } = overrides
  return {
    sessionId: 's-a',
    messageId,
    senderId: 'u-other',
    speaker: '阿明',
    role: 'other',
    timestamp: 100,
    content: '内容',
    matches: ['recent'],
    ...rest,
  }
}

test('the example response passes both citation parsing and profile review', () => {
  const request = buildObservationRequest({ sessionId: 's-a', senderId: 'u-other' }, [
    row({ messageId: 1, content: '请先发清单' }),
    row({ messageId: 2, content: '请列出配件' }),
  ])
  const example = request.system.split('\n').find((line) => line.startsWith('格式：'))
  assert.ok(example)
  const proposed = parseObservationResponse(request, example.slice('格式：'.length))
  const reviewed = reviewObservations(request.scope, request.messages, proposed)
  assert.equal(reviewed.length, 1)
  assert.deepEqual(
    reviewed[0].citations.map((citation) => citation.messageId),
    [1, 2]
  )
})

test('builds a request only from the stable counterpart senderId in one session', () => {
  const selected = [
    row({ messageId: 1, senderId: 'u-me', speaker: '我', role: 'me', content: '我发的' }),
    row({ messageId: 2, senderId: 'u-other', speaker: '阿明', content: '先发清单' }),
    row({ messageId: 3, senderId: 'u-imposter', speaker: '阿明', content: '同名不同人' }),
    row({ messageId: 4, sessionId: 's-b', content: '别的会话' }),
    row({ messageId: 5, senderId: 'u-other', speaker: '对方旧名', content: '改名后仍是我' }),
  ]
  const request = buildObservationRequest({ sessionId: 's-a', senderId: 'u-other' }, selected)
  assert.deepEqual(request.scope, { sessionId: 's-a', speaker: 'u-other' })
  assert.deepEqual(request.messages, [
    { sessionId: 's-a', speaker: 'u-other', messageId: 2, content: '先发清单' },
    { sessionId: 's-a', speaker: 'u-other', messageId: 5, content: '改名后仍是我' },
  ])
  const payload = JSON.parse(request.user) as {
    sessionId: string
    senderId: string
    messages: Array<{ messageId: number; content: string }>
  }
  assert.equal(payload.sessionId, 's-a')
  assert.equal(payload.senderId, 'u-other')
  assert.deepEqual(
    payload.messages.map((message) => [message.messageId, message.content]),
    [
      [2, '先发清单'],
      [5, '改名后仍是我'],
    ]
  )
  assert.equal(request.user.includes('同名不同人'), false)
  assert.equal(request.user.includes('我发的'), false)
  assert.equal(request.user.includes('别的会话'), false)
  assert.equal(request.user.includes('阿明'), false)
})

test('excludes message ids repeated anywhere in the session as ambiguous', () => {
  const selected = [
    row({ messageId: 1, content: '重复原话' }),
    row({ messageId: 1, content: '另一个重复' }),
    row({ messageId: 2, senderId: 'u-imposter', speaker: '阿明', content: '冒名同编号' }),
    row({ messageId: 2, content: '目标也被同编号污染' }),
    row({ messageId: 3, content: '唯一可引用' }),
  ]
  const request = buildObservationRequest({ sessionId: 's-a', senderId: 'u-other' }, selected)
  assert.deepEqual(
    request.messages.map((message) => message.messageId),
    [3]
  )
})

test('rejects missing scope or no eligible counterpart messages', () => {
  assert.throws(
    () => buildObservationRequest({ sessionId: '  ', senderId: 'u-other' }, [row({ messageId: 1 })]),
    /sessionId/
  )
  assert.throws(() => buildObservationRequest({ sessionId: 's-a', senderId: '' }, [row({ messageId: 1 })]), /senderId/)
  assert.throws(
    () =>
      buildObservationRequest({ sessionId: 's-a', senderId: 'u-other' }, [
        row({ messageId: 1, senderId: 'u-me', role: 'me' }),
      ]),
    /no selected messages/
  )
  assert.throws(
    () => buildObservationRequest({ sessionId: 's-a', senderId: 'u-other' }, [row({ messageId: 1, sessionId: 's-b' })]),
    /no selected messages/
  )
})

test('binds parsed citations to exact messages and feeds profile verification', async () => {
  const selected = [
    row({ messageId: 11, timestamp: 110, content: '先发清单我看看' }),
    row({ messageId: 12, timestamp: 120, content: '别急着付款，核对完再说' }),
  ]
  const request = buildObservationRequest({ sessionId: 's-a', senderId: 'u-other' }, selected)
  const response = JSON.stringify({
    observations: [
      {
        summary: '倾向先核对清单再付款',
        citations: [
          { messageId: 11, quote: '先发清单我看看' },
          { messageId: 12, quote: '核对完再说' },
        ],
      },
    ],
  })
  const parsed = parseObservationResponse(request, response)
  assert.deepEqual(parsed, [
    {
      summary: '倾向先核对清单再付款',
      citations: [
        { sessionId: 's-a', speaker: 'u-other', messageId: 11, quote: '先发清单我看看' },
        { sessionId: 's-a', speaker: 'u-other', messageId: 12, quote: '核对完再说' },
      ],
    },
  ])
  const reviewed = reviewObservations(request.scope, request.messages, parsed)
  assert.equal(reviewed.length, 1)
  assert.equal(reviewed[0].kind, 'inference')
  assert.equal(reviewed[0].distinctMessages, 2)
  assert.deepEqual(reviewed[0].citations, parsed[0].citations)
})

test('drops observations with unbound, paraphrased, ambiguous, or mismatched quotes', () => {
  const request = buildObservationRequest({ sessionId: 's-a', senderId: 'u-other' }, [
    row({ messageId: 11, content: '先发清单我看看，然后核对付款方式' }),
    row({ messageId: 12, content: '别急着付款\n核对完再说' }),
    row({ messageId: 13, senderId: 'u-imposter', speaker: '阿明', content: '直接转账' }),
  ])
  const badObservations = [
    { summary: '前缀相同但后文编造', citations: [{ messageId: 11, quote: '先发清单我看看，然后直接转账' }] },
    { summary: '引用同名他人消息', citations: [{ messageId: 13, quote: '直接转账' }] },
    { summary: '引语来自另一条消息', citations: [{ messageId: 11, quote: '别急着付款' }] },
    { summary: '空白被改写', citations: [{ messageId: 12, quote: '别急着付款 核对完再说' }] },
    {
      summary: '混入一条坏引用',
      citations: [
        { messageId: 11, quote: '先发清单我看看' },
        { messageId: 12, quote: '不存在的字' },
      ],
    },
    { summary: '缺少消息标识', citations: [{ quote: '先发清单我看看' }] },
  ]
  for (const observation of badObservations) {
    assert.deepEqual(parseObservationResponse(request, JSON.stringify({ observations: [observation] })), [])
  }
})

test('ignores model-supplied identity fields and binds canonical scope metadata', () => {
  const request = buildObservationRequest({ sessionId: 's-a', senderId: 'u-other' }, [
    row({ messageId: 11, content: '先发清单我看看' }),
    row({ messageId: 12, content: '别急着付款' }),
  ])
  const response = JSON.stringify({
    observations: [
      {
        summary: '先核对',
        citations: [
          { messageId: 11, quote: '先发清单我看看', speaker: '阿明', sessionId: 's-b' },
          { messageId: 12, quote: '别急着付款', speaker: 'u-imposter' },
        ],
      },
    ],
  })
  assert.deepEqual(parseObservationResponse(request, response), [
    {
      summary: '先核对',
      citations: [
        { sessionId: 's-a', speaker: 'u-other', messageId: 11, quote: '先发清单我看看' },
        { sessionId: 's-a', speaker: 'u-other', messageId: 12, quote: '别急着付款' },
      ],
    },
  ])
})

test('leaves two-distinct-message and deduplication rules to profile verification', () => {
  const request = buildObservationRequest({ sessionId: 's-a', senderId: 'u-other' }, [
    row({ messageId: 11, content: '先发清单我看看' }),
    row({ messageId: 12, content: '别急着付款' }),
  ])
  const parsed = parseObservationResponse(
    request,
    JSON.stringify({
      observations: [
        { summary: '只有一条', citations: [{ messageId: 11, quote: '先发清单我看看' }] },
        {
          summary: '同一条重复两次',
          citations: [
            { messageId: 11, quote: '先发清单我看看' },
            { messageId: 11, quote: '先发清单' },
          ],
        },
        {
          summary: '两条可验证',
          citations: [
            { messageId: 11, quote: '先发清单我看看' },
            { messageId: 12, quote: '别急着付款' },
          ],
        },
      ],
    })
  )
  assert.equal(parsed.length, 3)
  const reviewed = reviewObservations(request.scope, request.messages, parsed)
  assert.deepEqual(
    reviewed.map((observation) => observation.summary),
    ['两条可验证']
  )
})

test('drops invisible summaries and excerpts but preserves visible quotes verbatim', () => {
  const first = '\u200B先看清单 👩‍💻'
  const request = buildObservationRequest({ sessionId: 's-a', senderId: 'u-other' }, [
    row({ messageId: 11, content: first }),
    row({ messageId: 12, content: '周二核对' }),
  ])
  const citations = [
    { messageId: 11, quote: first },
    { messageId: 12, quote: '周二核对' },
  ]
  const valid = { summary: '先核对明细', citations }
  const observations = [
    { summary: '\u2060\uFE0F', citations },
    { summary: '没有可见引用', citations: [{ messageId: 11, quote: '\u200B' }, citations[1]] },
    valid,
  ]
  const parsed = parseObservationResponse(request, JSON.stringify({ observations }))
  assert.deepEqual(
    parsed.map((entry) => entry.summary),
    [valid.summary]
  )
  const reviewed = reviewObservations(request.scope, request.messages, parsed)
  assert.equal(reviewed.length, 1)
  assert.equal(reviewed[0].citations[0].quote, first)
})

test('rejects malformed responses and skips structurally invalid entries', () => {
  const request = buildObservationRequest({ sessionId: 's-a', senderId: 'u-other' }, [
    row({ messageId: 11, content: '先发清单我看看' }),
  ])
  assert.throws(() => parseObservationResponse(request, 'not json'), /JSON/)
  assert.throws(() => parseObservationResponse(request, JSON.stringify({ observations: {} })), /observations array/)
  assert.deepEqual(
    parseObservationResponse(request, JSON.stringify({ observations: [null, 'x', { summary: ' ', citations: [] }] })),
    []
  )
})
