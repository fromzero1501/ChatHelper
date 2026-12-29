// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import test from 'node:test'
import { buildStyleHints } from './style-hints.ts'
import type { ReadyStyleAnalysis, StyleLength, StyleProfile, StylePunctuation, StyleStructure } from './style.ts'

interface ProfileOverrides {
  sampleCount?: number
  length?: Partial<StyleLength>
  punctuation?: Partial<StylePunctuation>
  structure?: Partial<StyleStructure>
}

function ready(overrides: ProfileOverrides = {}): ReadyStyleAnalysis {
  const { sampleCount = 5, length = {}, punctuation = {}, structure = {} } = overrides
  const base: StyleProfile = {
    sampleCount,
    length: { averageChars: 20, medianChars: 20, shortRatio: 0.2, longRatio: 0.2, ...length },
    punctuation: {
      marksPerMessage: 1,
      commaRate: 0.4,
      periodRate: 0.4,
      questionRate: 0.2,
      exclamationRate: 0.2,
      ellipsisRate: 0.2,
      endsWithMarkRate: 0.5,
      ...punctuation,
    },
    structure: { multiLineRate: 0.2, listMessageRate: 0.2, listItemsPerMessage: 0.4, ...structure },
  }
  return { status: 'ready', profile: base }
}

test('returns no hints when fewer than five samples are available', () => {
  assert.deepEqual(buildStyleHints({ status: 'insufficient', sampleCount: 4, minSamples: 5 }), [])
  assert.deepEqual(buildStyleHints(ready({ sampleCount: 4 })), [])
  assert.equal(buildStyleHints(ready({ sampleCount: 5 })).length > 0, true)
})

test('describes message length with a short, long, or neutral hint', () => {
  const cases: Array<{ overrides: ProfileOverrides; expected: string[] }> = [
    { overrides: { length: { shortRatio: 0.5, averageChars: 12 } }, expected: ['消息通常较短（平均约 12 字）'] },
    { overrides: { length: { longRatio: 0.3, averageChars: 55 } }, expected: ['消息通常较长（平均约 55 字）'] },
    { overrides: { length: { averageChars: 20 } }, expected: ['平均单条约 20 字'] },
  ]
  for (const { overrides, expected } of cases) {
    assert.deepEqual(buildStyleHints(ready(overrides)), expected)
  }
})

test('describes list and multiline habits with list taking precedence', () => {
  const cases: Array<{ overrides: ProfileOverrides; expected: string[] }> = [
    { overrides: { structure: { listMessageRate: 0.3 } }, expected: ['平均单条约 20 字', '常用分条表达'] },
    { overrides: { structure: { multiLineRate: 0.5 } }, expected: ['平均单条约 20 字', '常用多行表达'] },
    {
      overrides: { structure: { listMessageRate: 0.3, multiLineRate: 0.9 } },
      expected: ['平均单条约 20 字', '常用分条表达'],
    },
  ]
  for (const { overrides, expected } of cases) {
    assert.deepEqual(buildStyleHints(ready(overrides)), expected)
  }
})

test('describes punctuation density and sentence endings', () => {
  const cases: Array<{ overrides: ProfileOverrides; expected: string[] }> = [
    {
      overrides: { punctuation: { marksPerMessage: 0.5, endsWithMarkRate: 0.9 } },
      expected: ['平均单条约 20 字', '标点较少'],
    },
    {
      overrides: { punctuation: { marksPerMessage: 2, endsWithMarkRate: 0.3 } },
      expected: ['平均单条约 20 字', '标点较多', '句末常省略标点'],
    },
    {
      overrides: { punctuation: { marksPerMessage: 1, endsWithMarkRate: 0.8 } },
      expected: ['平均单条约 20 字', '句末通常带标点'],
    },
  ]
  for (const { overrides, expected } of cases) {
    assert.deepEqual(buildStyleHints(ready(overrides)), expected)
  }
})

test('summarizes question, exclamation, and ellipsis usage', () => {
  const cases: Array<{ overrides: ProfileOverrides; expected: string[] }> = [
    { overrides: { punctuation: { questionRate: 0.3 } }, expected: ['平均单条约 20 字', '问句较多'] },
    {
      overrides: { punctuation: { questionRate: 0.3, exclamationRate: 0.3 } },
      expected: ['平均单条约 20 字', '问句和感叹句较多'],
    },
    {
      overrides: { punctuation: { questionRate: 0.3, exclamationRate: 0.3, ellipsisRate: 0.3 } },
      expected: ['平均单条约 20 字', '问句、感叹句和省略号较多'],
    },
  ]
  for (const { overrides, expected } of cases) {
    assert.deepEqual(buildStyleHints(ready(overrides)), expected)
  }
})

test('builds a compact hint list from metrics without echoing source text or identity', () => {
  const analysis = Object.assign(
    ready({
      length: { averageChars: 12, shortRatio: 0.6 },
      punctuation: {
        marksPerMessage: 2.4,
        questionRate: 0.4,
        exclamationRate: 0.4,
        ellipsisRate: 0.4,
        endsWithMarkRate: 0.2,
      },
      structure: { listMessageRate: 0.4, multiLineRate: 0.8 },
    }),
    { sourceText: '原句标记KEEP-OUT', identity: '具体身份' }
  )
  const hints = buildStyleHints(analysis)
  assert.deepEqual(hints, [
    '消息通常较短（平均约 12 字）',
    '常用分条表达',
    '标点较多',
    '句末常省略标点',
    '问句、感叹句和省略号较多',
  ])
  const text = hints.join('\n')
  assert.equal(text.includes('KEEP-OUT'), false)
  assert.equal(text.includes('具体身份'), false)
})
