// SPDX-License-Identifier: AGPL-3.0-only

export const MIN_STYLE_SAMPLES = 5
export const SHORT_MESSAGE_MAX_CHARS = 15
export const LONG_MESSAGE_MIN_CHARS = 50

export type StyleRole = 'me' | 'other'
export type StyleOrigin = 'human' | 'ai'

/**
 * Message row accepted for style sampling. A persisted sent history row
 * ({ sessionId, role, content }) can be passed directly. If a list also contains drafts
 * or AI suggestions, mark them sent: false or origin: 'ai' so they are excluded.
 */
export interface StyleMessage {
  sessionId: string
  role: StyleRole
  content: string
  /** Defaults to true for historical chat rows. Set false for messages not actually sent. */
  sent?: boolean
  /** Defaults to 'human' for historical chat rows. Set 'ai' for generated suggestions. */
  origin?: StyleOrigin
}

export interface StyleLength {
  /** Mean visible characters per message, excluding whitespace. */
  averageChars: number
  medianChars: number
  /** Share of messages at or below SHORT_MESSAGE_MAX_CHARS. */
  shortRatio: number
  /** Share of messages at or above LONG_MESSAGE_MIN_CHARS. */
  longRatio: number
}

export interface StylePunctuation {
  /** Mean punctuation marks per message. */
  marksPerMessage: number
  /** Share of messages containing at least one mark of the category. */
  commaRate: number
  periodRate: number
  questionRate: number
  exclamationRate: number
  ellipsisRate: number
  /** Share of messages ending with terminal punctuation. */
  endsWithMarkRate: number
}

export interface StyleStructure {
  /** Share of messages containing a line break. */
  multiLineRate: number
  /** Share of messages containing at least two list items. */
  listMessageRate: number
  /** Mean list items per message. */
  listItemsPerMessage: number
}

export interface StyleProfile {
  sampleCount: number
  length: StyleLength
  punctuation: StylePunctuation
  structure: StyleStructure
}

export interface InsufficientStyleAnalysis {
  status: 'insufficient'
  sampleCount: number
  minSamples: number
}

export interface ReadyStyleAnalysis {
  status: 'ready'
  profile: StyleProfile
}

export type StyleAnalysis = InsufficientStyleAnalysis | ReadyStyleAnalysis

const COMMA = /[，,]/u
const PERIOD = /[。．]|(?<!\.)\.(?!\.)(?!\d)/u
const QUESTION = /[？?]/u
const EXCLAMATION = /[！!]/u
const ELLIPSIS = /…|\.{3}|。{3}/u
const PUNCTUATION_MARK = /[，,。．.！!？?…~～；;：:、]/gu
const TERMINAL_MARK = /[。．.！!？?…~～]$/u
const CLOSING_MARK = /[」』”"'）)】\]]+$/u
const LIST_ITEM =
  /(?:^|[\n。；;！!？?\s])[ \t]*(?:\d{1,2}(?:[.．](?!\d)|[、)）])|[①-⑳]|[一二三四五六七八九十]+[、.）)]|[-*•·●○▪◦])[ \t]*\S/gu

function visibleLength(text: string): number {
  return Array.from(text.replace(/\s/gu, '')).length
}

function countMarks(text: string): number {
  return text.match(PUNCTUATION_MARK)?.length ?? 0
}

function countListItems(text: string): number {
  return text.match(LIST_ITEM)?.length ?? 0
}

function endsWithTerminalMark(text: string): boolean {
  return TERMINAL_MARK.test(text.replace(CLOSING_MARK, ''))
}

function round(value: number): number {
  return Math.round(value * 100) / 100
}

function share(count: number, total: number): number {
  return round(count / total)
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function buildProfile(samples: readonly string[]): StyleProfile {
  const count = samples.length
  const lengths = samples.map(visibleLength)
  let commaCount = 0
  let periodCount = 0
  let questionCount = 0
  let exclamationCount = 0
  let ellipsisCount = 0
  let terminalCount = 0
  let markCount = 0
  let multiLineCount = 0
  let listMessageCount = 0
  let listItemCount = 0

  for (const text of samples) {
    if (COMMA.test(text)) commaCount++
    if (PERIOD.test(text)) periodCount++
    if (QUESTION.test(text)) questionCount++
    if (EXCLAMATION.test(text)) exclamationCount++
    if (ELLIPSIS.test(text)) ellipsisCount++
    if (endsWithTerminalMark(text)) terminalCount++
    markCount += countMarks(text)
    if (text.includes('\n')) multiLineCount++
    const items = countListItems(text)
    listItemCount += items
    if (items >= 2) listMessageCount++
  }

  return {
    sampleCount: count,
    length: {
      averageChars: round(lengths.reduce((sum, length) => sum + length, 0) / count),
      medianChars: round(median(lengths)),
      shortRatio: share(lengths.filter((length) => length <= SHORT_MESSAGE_MAX_CHARS).length, count),
      longRatio: share(lengths.filter((length) => length >= LONG_MESSAGE_MIN_CHARS).length, count),
    },
    punctuation: {
      marksPerMessage: round(markCount / count),
      commaRate: share(commaCount, count),
      periodRate: share(periodCount, count),
      questionRate: share(questionCount, count),
      exclamationRate: share(exclamationCount, count),
      ellipsisRate: share(ellipsisCount, count),
      endsWithMarkRate: share(terminalCount, count),
    },
    structure: {
      multiLineRate: share(multiLineCount, count),
      listMessageRate: share(listMessageCount, count),
      listItemsPerMessage: round(listItemCount / count),
    },
  }
}

/**
 * Compute an objective style profile from the user's own, actually sent human messages
 * in the same session. Returns an insufficient result below MIN_STYLE_SAMPLES.
 * The result contains only aggregate numbers, never original message text.
 */
export function analyzeUserStyle(messages: readonly StyleMessage[], sessionId: string): StyleAnalysis {
  const samples: string[] = []
  for (const message of messages) {
    if (message.sessionId !== sessionId) continue
    if (message.role !== 'me') continue
    if (message.origin === 'ai') continue
    if (message.sent === false) continue
    const text = message.content.trim()
    if (text) samples.push(text)
  }
  if (samples.length < MIN_STYLE_SAMPLES) {
    return { status: 'insufficient', sampleCount: samples.length, minSamples: MIN_STYLE_SAMPLES }
  }
  return { status: 'ready', profile: buildProfile(samples) }
}
