// SPDX-License-Identifier: AGPL-3.0-only
import { selectHistory, type HistorySelectionInput, type SelectedHistoryMessage } from './history'
import { analyzeUserStyle } from './style'

// The export stores the quoted text and reply together. Never rewrite either part.
export function hasInlineQuote(content: string): boolean {
  // Google Chat also exports quotes with no author as "> text" above the reply.
  const first = content.trimStart()
  const end = first.search(/[\r\n\u2028\u2029]/u)
  if (end < 0 || !first.startsWith('>')) return false
  const header = first.slice(1, end)
  return /^\s+\S/.test(header) || /^.+[:：]/.test(header)
}

export function isProfileSource(row: { role: 'me' | 'other'; content: string }) {
  if (/^\s*(?:(?:\[(?:(?:合并)?转发|引用|聊天记录)\]|【(?:(?:合并)?转发|引用|聊天记录)】)|＞|>|引用[:：])/m.test(row.content)) return false
  return row.role === 'other' && !hasInlineQuote(row.content)
}

// This preview contains raw local data and must never be serialized as a model request.
export function makeLocalPreview(input: HistorySelectionInput) {
  const { messages } = selectHistory(input)
  const own = messages.filter((row) => row.role === 'me')
  // Some text exports inline another speaker’s quote above the reply. Keep the original intact.
  const samples = input.manualEntry ? [] : own.filter((row) => !hasInlineQuote(row.content))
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
  approved: readonly Pick<SelectedHistoryMessage, 'messageId' | 'content' | 'senderId' | 'sessionId'>[]
}

// Consent covers exact rows, not just mutable identifiers. Do not partially approve a stale selection.
export function approvedExcerpts(input: HistorySelectionInput, consent: HistoryConsent) {
  if (
    input.sessionId !== consent.sessionId ||
    input.meId !== consent.meId ||
    input.otherId !== consent.otherId ||
    !consent.approved.length
  ) return []
  const selected = selectHistory(input).messages
  const ids = new Set<number>()
  for (const item of consent.approved) {
    if (ids.has(item.messageId) || item.sessionId !== input.sessionId) return []
    const source = selected.find((row) => row.messageId === item.messageId)
    if (!source || source.content !== item.content || source.senderId !== item.senderId) return []
    ids.add(item.messageId)
  }
  return selected
    .filter((row) => ids.has(row.messageId))
    .map(({ role, content }) => ({ role, content }))
}
