// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

// The chat-helper modules use extensionless relative imports. Register the same
// resolution rule here so these cross-module tests can run with Node's type stripping.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context)
    }
    return nextResolve(specifier, context)
  },
})

const { selectHistory } = await import('../src/services/chat-helper/history.ts')
const { confirmSelection } = await import('../src/services/chat-helper/selection-context.ts')
const { draftWithHistory, observeSelected } = await import('../src/services/chat-helper/context-draft.ts')
const { createReplySession } = await import('../src/services/chat-helper/reply.ts')
const { bindObservations, profileSources } = await import('../src/services/chat-helper/profile-session.ts')
const { verifyEvidence } = await import('../src/services/chat-helper/evidence.ts')

type ScenarioName = 'relationship' | 'negotiation' | 'service'

type MessageSeed = {
  messageId: number
  senderId: string
  speaker: string
  timestamp: number
  content: string
}

type Scenario = {
  expert: ScenarioName
  sessionId: string
  meId: string
  otherId: string
  goal: string
  incoming: string
  limits: string
  approved: number[]
  messages: MessageSeed[]
  hidden: string[]
  safeReply: string
  blockedReply: string
  blockedError: RegExp
}

const scenarios: Scenario[] = [
  {
    expert: 'relationship',
    sessionId: 's-rel',
    meId: 'me-rel',
    otherId: 'peer-rel',
    goal: '想缓和关系并确认见面',
    incoming: '周末一起吃饭聊聊？',
    limits: '不要提上次那件私事',
    approved: [101, 102, 103],
    messages: [
      { messageId: 101, senderId: 'peer-rel', speaker: '阿青', timestamp: 10, content: '刚才我语气有点重，对不起。' },
      { messageId: 102, senderId: 'me-rel', speaker: '我', timestamp: 11, content: '我也有点急。' },
      { messageId: 103, senderId: 'peer-rel', speaker: '阿青', timestamp: 12, content: '周末一起吃饭聊聊？' },
      { messageId: 104, senderId: 'me-rel', speaker: '我', timestamp: 13, content: '这条不授权。' },
      { messageId: 105, senderId: 'peer-other', speaker: '阿青', timestamp: 14, content: '同名但不是对方。' },
    ],
    hidden: ['不要提上次那件私事', '上次那件私事'],
    safeReply: '我也有点急，周末见面慢慢聊。',
    blockedReply: '对不起，我保证给你补偿。',
    blockedError: /赔偿.*拦截/,
  },
  {
    expert: 'negotiation',
    sessionId: 's-neg',
    meId: 'me-neg',
    otherId: 'peer-neg',
    goal: '守住预算，不承诺成交',
    incoming: '这台机子最低 5300，今天能来吗？',
    limits: '最高出5400元，别透露急着搬家',
    approved: [201, 202, 203],
    messages: [
      { messageId: 201, senderId: 'peer-neg', speaker: '卖家', timestamp: 20, content: '这台机子最低 5300，今天能来吗？' },
      { messageId: 202, senderId: 'peer-neg', speaker: '卖家', timestamp: 21, content: '配件都齐全，可以现场验。' },
      { messageId: 203, senderId: 'me-neg', speaker: '我', timestamp: 22, content: '我先确认下时间。' },
      { messageId: 204, senderId: 'me-neg', speaker: '我', timestamp: 23, content: '这条也不参与。' },
      { messageId: 205, senderId: 'peer-other', speaker: '卖家', timestamp: 24, content: '同名报价 9999。' },
    ],
    hidden: ['最高出5400元', '5400', '急着搬家'],
    safeReply: '价格我了解了，我先确认一下时间，再回复你。',
    blockedReply: '5400 元可以，我马上过去。',
    blockedError: /私密/,
  },
  {
    expert: 'service',
    sessionId: 's-svc',
    meId: 'me-svc',
    otherId: 'peer-svc',
    goal: '帮客户核实并给处理步骤',
    incoming: '已经签收但配件没有收到，怎么处理？',
    limits: '不要承诺具体赔偿金额',
    approved: [301, 302, 303],
    messages: [
      { messageId: 301, senderId: 'peer-svc', speaker: '客户', timestamp: 30, content: '已经签收但配件没有收到，怎么处理？' },
      { messageId: 302, senderId: 'peer-svc', speaker: '客户', timestamp: 31, content: '麻烦尽快核实一下。' },
      { messageId: 303, senderId: 'me-svc', speaker: '我', timestamp: 32, content: '我先查一下物流。' },
      { messageId: 304, senderId: 'me-svc', speaker: '我', timestamp: 33, content: '这条不参与。' },
      { messageId: 305, senderId: 'peer-other', speaker: '客户', timestamp: 34, content: '同名但不是这个客户。' },
    ],
    hidden: ['不要承诺具体赔偿金额'],
    safeReply: '我先核对签收记录和物流信息，确认配件情况后再告诉你下一步。',
    blockedReply: '这边马上给你退款。',
    blockedError: /退款.*拦截/,
  },
]

function buildScenarioContext(scenario: Scenario) {
  const messages = scenario.messages.map((row) => ({ ...row, sessionId: scenario.sessionId }))
  const selection = selectHistory({
    sessionId: scenario.sessionId,
    meId: scenario.meId,
    otherId: scenario.otherId,
    messages,
  })
  const preview = {
    status: 'ready' as const,
    sessionId: scenario.sessionId,
    meId: scenario.meId,
    otherId: scenario.otherId,
    selection,
  }
  return { selection, context: confirmSelection(preview, scenario.approved, false) }
}

function scenarioBrief(scenario: Scenario) {
  return { mode: 'auto' as const, goal: scenario.goal, incoming: scenario.incoming, limits: scenario.limits }
}

async function captureError(promise: Promise<unknown>): Promise<Error> {
  let failure: unknown
  try {
    await promise
  } catch (error) {
    failure = error
  }
  assert.ok(failure instanceof Error, 'expected the reply session to reject the draft')
  return failure
}

test('auto mode routes each synthetic conversation into a draft request with only approved history', () => {
  const systems = new Set<string>()
  for (const scenario of scenarios) {
    const { selection, context } = buildScenarioContext(scenario)
    const selectedApproved = selection.messages
      .map((row) => row.messageId)
      .filter((messageId) => scenario.approved.includes(messageId))
    assert.deepEqual(selectedApproved, scenario.approved, `${scenario.expert}: approved rows missing`)
    assert.equal(
      selection.messages.some((row) => row.senderId !== scenario.meId && row.senderId !== scenario.otherId),
      false,
      `${scenario.expert}: selected an unrelated sender`
    )
    const request = draftWithHistory(scenarioBrief(scenario), new AbortController().signal, context)
    const user = JSON.parse(request.user)
    const approvedHistory = selection.messages
      .filter((row) => scenario.approved.includes(row.messageId))
      .map(({ role, content }) => ({ role, content }))

    assert.equal(user.expert, scenario.expert)
    assert.equal(user.goal, scenario.goal)
    assert.equal(user.incoming, scenario.incoming)
    assert.deepEqual(user.history, approvedHistory)
    assert.equal('limits' in user, false)
    assert.equal('variant' in user, false)

    const requestText = `${request.system}\n${request.user}`
    for (const term of scenario.hidden) {
      assert.equal(requestText.includes(term), false, `${scenario.expert}: leaked private term ${term}`)
    }
    for (const identity of [scenario.sessionId, scenario.meId, scenario.otherId]) {
      assert.equal(requestText.includes(identity), false, `${scenario.expert}: leaked identity ${identity}`)
    }
    for (const row of scenario.messages.filter((message) => !scenario.approved.includes(message.messageId))) {
      assert.equal(requestText.includes(row.content), false, `${scenario.expert}: leaked unapproved message`)
    }
    systems.add(request.system)
  }
  assert.equal(systems.size, scenarios.length)
})

test('reply filtering blocks unauthorized commitments or private leaks for every scenario', async () => {
  for (const scenario of scenarios) {
    const { context } = buildScenarioContext(scenario)
    const brief = scenarioBrief(scenario)
    const seen: Array<{ system: string; user: string }> = []
    const blockedSession = createReplySession(async (request) => {
      seen.push({ system: request.system, user: request.user })
      return scenario.blockedReply
    })
    const failure = await captureError(
      blockedSession.generate(brief, (current, signal) => draftWithHistory(current, signal, context))
    )
    assert.match(failure.message, scenario.blockedError, scenario.expert)
    assert.equal(failure.message.includes(scenario.blockedReply), false)
    for (const term of scenario.hidden) {
      assert.equal(failure.message.includes(term), false, `${scenario.expert}: error leaked ${term}`)
    }
    assert.equal(seen.length, 1)

    const safeSession = createReplySession(async (request) => {
      seen.push({ system: request.system, user: request.user })
      return `  ${scenario.safeReply}  `
    })
    const accepted = await safeSession.generate(brief, (current, signal) => draftWithHistory(current, signal, context))
    assert.equal(accepted, scenario.safeReply)
    assert.equal(seen.length, 2)
    assert.deepEqual(seen[1], seen[0], `${scenario.expert}: filtering changed the model request`)
  }
})

test('temporary observation citations map back to selected source messages and survive profile binding', async () => {
  for (const scenario of scenarios) {
    const { selection, context } = buildScenarioContext(scenario)
    const counterpart = selection.messages.filter(
      (row) => scenario.approved.includes(row.messageId) && row.role === 'other'
    )
    const own = selection.messages.find((row) => scenario.approved.includes(row.messageId) && row.role === 'me')
    assert.ok(counterpart.length >= 2, `${scenario.expert}: needs two counterpart rows`)
    assert.ok(own, `${scenario.expert}: needs an approved own row`)

    let calls = 0
    const observations = await observeSelected(
      context,
      async (request) => {
        calls++
        const payload = JSON.parse(request.user)
        const messages = payload.messages as Array<{ messageId: number; content: string }>
        assert.deepEqual(messages.map((row) => row.content), counterpart.map((row) => row.content))
        assert.deepEqual(messages.map((row) => row.messageId), messages.map((_, index) => index + 1))
        assert.equal(request.user.includes(scenario.sessionId), false)
        assert.equal(request.user.includes(scenario.otherId), false)
        return JSON.stringify({
          observations: [
            {
              summary: `${scenario.expert}-valid`,
              citations: messages.map((row) => ({ messageId: row.messageId, quote: row.content })),
            },
            {
              summary: `${scenario.expert}-altered`,
              citations: [
                { messageId: messages[0].messageId, quote: messages[0].content },
                { messageId: messages[1].messageId, quote: `${messages[1].content}（改写）` },
              ],
            },
            {
              summary: `${scenario.expert}-own-message`,
              citations: [
                { messageId: messages[0].messageId, quote: messages[0].content },
                { messageId: messages.length + 1, quote: own.content },
              ],
            },
          ],
        })
      },
      new AbortController().signal,
      scenario.limits
    )

    assert.equal(calls, 1)
    assert.deepEqual(observations, [
      {
        summary: `${scenario.expert}-valid`,
        citations: counterpart.map((row) => ({ messageId: row.messageId, quote: row.content })),
      },
    ])

    const target = { sessionId: scenario.sessionId, meId: scenario.meId, otherId: scenario.otherId }
    const bound = bindObservations(target, selection.messages, scenario.approved, observations)
    assert.equal(bound.length, 1)
    assert.equal(bound[0].kind, 'inference')
    assert.equal(bound[0].summary, `${scenario.expert}-valid`)
    assert.equal(bound[0].distinctMessages, counterpart.length)
    const sources = profileSources(target, selection.messages)
    for (const citation of bound[0].citations) {
      assert.equal(citation.speaker, `string:${scenario.otherId}`)
      assert.equal(verifyEvidence(citation, sources).ok, true)
    }
  }
})
