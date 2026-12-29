// SPDX-License-Identifier: AGPL-3.0-only
import { MIN_STYLE_SAMPLES, type StyleAnalysis } from './style.ts'

const SHORT_RATIO = 0.5
const LONG_RATIO = 0.3
const LIST_RATIO = 0.3
const MULTILINE_RATIO = 0.5
const PUNCTUATION_LOW = 0.5
const PUNCTUATION_HIGH = 2
const ENDS_LOW = 0.3
const ENDS_HIGH = 0.8
const TONE_RATE = 0.3

function joinTone(labels: readonly string[]): string {
  if (labels.length === 1) return labels[0]
  if (labels.length === 2) return `${labels[0]}和${labels[1]}`
  return `${labels.slice(0, -1).join('、')}和${labels[labels.length - 1]}`
}

/**
 * Turn objective style metrics into brief Chinese expression hints for a prompt.
 * Returns an empty list for insufficient data or fewer than MIN_STYLE_SAMPLES
 * samples. Hints describe message form only and never echo source text or identity.
 */
export function buildStyleHints(analysis: StyleAnalysis): string[] {
  if (analysis.status !== 'ready') return []
  const { profile } = analysis
  if (profile.sampleCount < MIN_STYLE_SAMPLES) return []
  const { length, punctuation, structure } = profile
  const hints: string[] = []

  if (length.shortRatio >= SHORT_RATIO) {
    hints.push(`消息通常较短（平均约 ${length.averageChars} 字）`)
  } else if (length.longRatio >= LONG_RATIO) {
    hints.push(`消息通常较长（平均约 ${length.averageChars} 字）`)
  } else {
    hints.push(`平均单条约 ${length.averageChars} 字`)
  }

  if (structure.listMessageRate >= LIST_RATIO) {
    hints.push('常用分条表达')
  } else if (structure.multiLineRate >= MULTILINE_RATIO) {
    hints.push('常用多行表达')
  }

  if (punctuation.marksPerMessage <= PUNCTUATION_LOW) {
    hints.push('标点较少')
  } else {
    if (punctuation.marksPerMessage >= PUNCTUATION_HIGH) hints.push('标点较多')
    if (punctuation.endsWithMarkRate <= ENDS_LOW) {
      hints.push('句末常省略标点')
    } else if (punctuation.endsWithMarkRate >= ENDS_HIGH) {
      hints.push('句末通常带标点')
    }
  }

  const tones: string[] = []
  if (punctuation.questionRate >= TONE_RATE) tones.push('问句')
  if (punctuation.exclamationRate >= TONE_RATE) tones.push('感叹句')
  if (punctuation.ellipsisRate >= TONE_RATE) tones.push('省略号')
  if (tones.length > 0) hints.push(`${joinTone(tones)}较多`)

  return hints
}
