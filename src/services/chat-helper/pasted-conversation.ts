// SPDX-License-Identifier: AGPL-3.0-only

import { isQuotableContent, type HistoryMessage, type HistorySelectionInput } from './history.ts'

export const MAX_PASTED_LINES = 2000
export const MAX_PASTED_CHARS = 200_000

const ME_ID = 'self'
const OTHER_ID = 'peer'

export type PastedConversationErrorKind = 'invalid_session' | 'too_long' | 'too_many_lines' | 'invalid_lines'

export class PastedConversationError extends Error {
  readonly kind: PastedConversationErrorKind
  /** 1-based input line numbers. Empty when the error is not about specific lines. */
  readonly lineNumbers: readonly number[]

  constructor(kind: PastedConversationErrorKind, lineNumbers: readonly number[], message: string) {
    super(message)
    this.name = 'PastedConversationError'
    this.kind = kind
    this.lineNumbers = lineNumbers
  }
}

function checkedLines(text: string): string[] {
  if (text.length > MAX_PASTED_CHARS) {
    throw new PastedConversationError('too_long', [], `Pasted conversation exceeds ${MAX_PASTED_CHARS} characters`)
  }

  const lines = text.split(/\r\n|[\r\n\v\f\u2028\u2029]/u)
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  if (lines.length > MAX_PASTED_LINES) {
    throw new PastedConversationError('too_many_lines', [], `Pasted conversation exceeds ${MAX_PASTED_LINES} lines`)
  }
  return lines
}

// A transcript may still be under correction. Check capacity without interpreting its speakers.
export function appendPastedTranscript(current: string, transcript: string): string {
  const separator = current && !/[\r\n\v\f\u2028\u2029]$/u.test(current) ? '\n' : ''
  const combined = current + separator + transcript
  checkedLines(combined)
  return combined
}

/**
 * Parse manually pasted chat lines into history input.
 * Every non-empty line must start with `我：` or `对方：` and text after the prefix is kept
 * verbatim. Blank lines are skipped, messageId is the original 1-based line number, and
 * timestamps are synthetic 1-based input order values. Invalid lines are reported by line
 * number only, never by their text.
 */
export function parsePastedConversation(text: string, sessionId: string): HistorySelectionInput {
  const normalizedSessionId = sessionId.trim()
  if (!normalizedSessionId) {
    throw new PastedConversationError('invalid_session', [], 'sessionId is required')
  }
  const lines = checkedLines(text)

  const messages: HistoryMessage[] = []
  const invalidLines: number[] = []
  let timestamp = 0
  lines.forEach((line, index) => {
    const lineNumber = index + 1
    if (line.trim() === '') return
    let senderId: string
    let speaker: string
    let prefixLength: number
    if (line.startsWith('我：')) {
      senderId = ME_ID
      speaker = '我'
      prefixLength = 2
    } else if (line.startsWith('对方：')) {
      senderId = OTHER_ID
      speaker = '对方'
      prefixLength = 3
    } else {
      invalidLines.push(lineNumber)
      return
    }
    const content = line.slice(prefixLength)
    if (!isQuotableContent(content)) {
      invalidLines.push(lineNumber)
      return
    }
    timestamp += 1
    messages.push({
      sessionId: normalizedSessionId,
      messageId: lineNumber,
      senderId,
      speaker,
      timestamp,
      content,
    })
  })

  if (invalidLines.length > 0) {
    const label = invalidLines.length === 1 ? 'line' : 'lines'
    throw new PastedConversationError(
      'invalid_lines',
      invalidLines,
      `Invalid pasted conversation ${label} ${invalidLines.join(', ')}: ` + 'expected 我： or 对方： followed by text.'
    )
  }

  return {
    sessionId: normalizedSessionId,
    meId: ME_ID,
    otherId: OTHER_ID,
    messages,
    manualEntry: true,
  }
}
