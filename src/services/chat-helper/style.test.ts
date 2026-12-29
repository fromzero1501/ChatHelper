// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import test from 'node:test'
import { analyzeUserStyle, MIN_STYLE_SAMPLES, type StyleMessage } from './style.ts'

const session = 'current-session'

function own(text: string, overrides: Partial<StyleMessage> = {}): StyleMessage {
  return { sessionId: session, role: 'me', content: text, ...overrides }
}

test('does not infer style from too few eligible messages', () => {
  const messages: StyleMessage[] = [
    own('第一句'),
    own('第二句'),
    own('第三句'),
    own('第四句'),
    own('   '),
    own('别人的发言', { role: 'other' }),
    own('AI 建议', { origin: 'ai' }),
    own('未发出的消息', { sent: false }),
    own('别的会话', { sessionId: 'another-session' }),
  ]
  assert.deepEqual(analyzeUserStyle(messages, session), {
    status: 'insufficient',
    sampleCount: 4,
    minSamples: MIN_STYLE_SAMPLES,
  })
})

test('measures only the current session user sent human messages', () => {
  const messages = [
    ...Array.from({ length: 5 }, () => own('好')),
    own('1. 第一条\n2. 第二条', { role: 'other' }),
    own('1. AI 第一条\n2. AI 第二条', { origin: 'ai' }),
    own('1. 未发第一条\n2. 未发第二条', { sent: false }),
    own('1. 别的会话第一条\n2. 别的会话第二条', { sessionId: 'another-session' }),
  ]
  const result = analyzeUserStyle(messages, session)
  assert.equal(result.status, 'ready')
  if (result.status !== 'ready') return
  assert.deepEqual(result.profile, {
    sampleCount: 5,
    length: { averageChars: 1, medianChars: 1, shortRatio: 1, longRatio: 0 },
    punctuation: {
      marksPerMessage: 0,
      commaRate: 0,
      periodRate: 0,
      questionRate: 0,
      exclamationRate: 0,
      ellipsisRate: 0,
      endsWithMarkRate: 0,
    },
    structure: { multiLineRate: 0, listMessageRate: 0, listItemsPerMessage: 0 },
  })
})

test('computes length, punctuation, and list metrics from the agreed definitions', () => {
  const messages = [
    own('好的'),
    own('可以，明天见。'),
    own('1. 先做A\n2. 再做B'),
    own('真的吗？太好了！'),
    own('嗯……'),
  ]
  assert.deepEqual(analyzeUserStyle(messages, session), {
    status: 'ready',
    profile: {
      sampleCount: 5,
      length: { averageChars: 6, medianChars: 7, shortRatio: 1, longRatio: 0 },
      punctuation: {
        marksPerMessage: 1.6,
        commaRate: 0.2,
        periodRate: 0.4,
        questionRate: 0.2,
        exclamationRate: 0.2,
        ellipsisRate: 0.2,
        endsWithMarkRate: 0.6,
      },
      structure: { multiLineRate: 0.2, listMessageRate: 0.2, listItemsPerMessage: 0.4 },
    },
  })
})

test('applies length buckets and rounds rates to two decimals', () => {
  const messages = [
    own('一'.repeat(10)),
    own('二'.repeat(15)),
    own('三'.repeat(50)),
    own('四'.repeat(20)),
    own('五'.repeat(30)),
    own('六'.repeat(40)),
  ]
  const result = analyzeUserStyle(messages, session)
  assert.equal(result.status, 'ready')
  if (result.status !== 'ready') return
  assert.deepEqual(result.profile.length, { averageChars: 27.5, medianChars: 25, shortRatio: 0.33, longRatio: 0.17 })
})

test('detects list structure', () => {
  const cases = [
    ['1. 第一步\n2. 第二步', 0.2],
    ['1、先做这个\n2、再做那个', 0.2],
    ['- 项目一\n- 项目二', 0.2],
    ['①第一条\n②第二条', 0.2],
    ['一、甲\n二、乙', 0.2],
    ['价格是 3.5 万，周五前确认。', 0],
  ] as const
  for (const [text, expected] of cases) {
    const messages = [own(text), own('普通一句'), own('普通二句'), own('普通三句'), own('普通四句')]
    const result = analyzeUserStyle(messages, session)
    assert.equal(result.status, 'ready')
    if (result.status !== 'ready') continue
    assert.equal(result.profile.structure.listMessageRate, expected, text)
  }
})

test('returns only aggregate numbers and never source text', () => {
  const messages = [own('原句标记KEEP-OUT'), own('第二条'), own('第三条'), own('第四条'), own('第五条')]
  const result = analyzeUserStyle(messages, session)
  assert.equal(result.status, 'ready')
  const serialized = JSON.stringify(result)
  assert.equal(serialized.includes('原句标记'), false)
  assert.equal(serialized.includes('KEEP-OUT'), false)
  assert.equal(serialized.includes('第二条'), false)
})
