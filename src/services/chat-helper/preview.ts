// SPDX-License-Identifier: AGPL-3.0-only
import {
  selectHistory,
  stripComparisonFormatting,
  type HistorySelectionInput,
  type SelectedHistoryMessage,
} from './history'
import { analyzeUserStyle } from './style'

// Mixed messages stay intact for approved replies, but cannot establish authorship.
const forwardedHeader =
  /^(?:\[\s*(?:合并转发|转发|引用|回复|聊天记录)\s*\]|【\s*(?:合并转发|转发|引用|回复|聊天记录)\s*】|(?:引用|转发|合并转发)\s*[:：])/u

export function hasInlineQuote(content: string): boolean {
  const lines = content.split(/[\r\n\v\f\u2028\u2029]/u)
  for (const [index, line] of lines.entries()) {
    // Ignore invisible formatting only for attribution; keep the original message intact.
    const text = stripComparisonFormatting(line)
      // Fold only fullwidth syntax, not symbols such as circled numbers.
      .replace(/[［］０-９．]/gu, (char) => char.normalize('NFKC'))
      .trimStart()
    if (forwardedHeader.test(text)) return true
    if (!text.startsWith('>') && !text.startsWith('＞')) continue
    const header = text.slice(1).trim()
    // An anonymous export quotes even numeric messages as "> text" above a reply.
    if (header && index < lines.length - 1 && /^\s/u.test(text.slice(1))) return true
    // A standalone comparison such as ">100 元" is not a quotation.
    if (header && !/^[=＝]?\s*\d+(?:\.\d+)?\s*(?:元|件|个|%|％)?$/u.test(header)) return true
  }
  return false
}

export function hasQuote(row: { content?: string | null; hasReply?: true }): boolean {
  return !!row.hasReply || hasInlineQuote(row.content ?? '')
}

export function isProfileSource(row: Pick<SelectedHistoryMessage, 'role' | 'content' | 'hasReply'>) {
  return row.role === 'other' && !hasQuote(row)
}

// This preview contains raw local data and must never be serialized as a model request.
export function makeLocalPreview(input: HistorySelectionInput) {
  const { messages } = selectHistory(input)
  const own = messages.filter((row) => row.role === 'me')
  // Some text exports inline another speaker’s quote above the reply. Keep the original intact.
  const samples = input.manualEntry ? [] : own.filter((row) => !hasQuote(row))
  const counterpart = messages.filter((row) => row.role === 'other')
  return {
    messages,
    ownCount: own.length,
    otherCount: counterpart.length,
    style: analyzeUserStyle(samples, input.sessionId),
  }
}

export interface HistoryConsent {
  sessionId: string
  meId: string | number
  otherId: string | number
  approved: readonly Pick<SelectedHistoryMessage, 'messageId' | 'content' | 'senderId' | 'sessionId' | 'hasReply'>[]
}

// Consent covers exact rows, not just mutable identifiers. Do not partially approve a stale selection.
export function approvedExcerpts(input: HistorySelectionInput, consent: HistoryConsent) {
  if (
    input.sessionId !== consent.sessionId ||
    input.meId !== consent.meId ||
    input.otherId !== consent.otherId ||
    !consent.approved.length
  )
    return []
  const selected = selectHistory(input).messages
  const ids = new Set<number>()
  for (const item of consent.approved) {
    if (ids.has(item.messageId) || item.sessionId !== input.sessionId) return []
    const source = selected.find((row) => row.messageId === item.messageId)
    if (
      !source ||
      source.content !== item.content ||
      source.senderId !== item.senderId ||
      source.hasReply !== item.hasReply
    ) {
      return []
    }
    ids.add(item.messageId)
  }
  return selected
    .filter((row) => ids.has(row.messageId))
    .map(({ role, content, hasReply }) => ({ role, content, ...(hasReply ? { hasReply } : {}) }))
}
