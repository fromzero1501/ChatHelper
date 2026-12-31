// SPDX-License-Identifier: AGPL-3.0-only

export type HistoryRole = 'me' | 'other'
export type HistoryMatch = 'recent' | 'related'

/** A message row supplied by the caller. Identifiers are required for selection. */
export interface HistoryMessage {
  sessionId?: string | null
  messageId?: number | null
  senderId?: string | number | null
  speaker?: string | null
  timestamp?: number | null
  content?: string | null
  hasReply?: true
}

export interface HistorySelectionInput {
  /** Manual speaker labels do not establish that a message was sent. */
  manualEntry?: true
  /** Only messages from this exact session are eligible. */
  sessionId: string
  /** Stable sender identity for the owner, matched against senderId. */
  meId: string | number
  /** Stable sender identity for the counterpart, matched against senderId. */
  otherId: string | number
  messages: readonly HistoryMessage[]
  /** Latest eligible messages to include, in chronological order. Defaults to 20. */
  recentLimit?: number
  /** Restrict recent picks to the recent window, not older search hits. */
  recentIds?: ReadonlySet<number>
  /** Terms used to pick additional related messages; matching is case- and width-insensitive. */
  keywords?: readonly string[]
  /** Latest related messages to include, in chronological order. Defaults to 20. */
  relatedLimit?: number
}

/** Selected message that remains traceable to the original row through session, speaker, and message id. */
export interface SelectedHistoryMessage {
  sessionId: string
  messageId: number
  senderId: string
  speaker: string
  role: HistoryRole
  timestamp: number
  /** Original text, left untouched. */
  content: string
  hasReply?: true
  matches: readonly HistoryMatch[]
}

export interface HistorySelection {
  manualEntry?: true
  /** Union of recent and related messages, chronological and deduplicated. */
  messages: SelectedHistoryMessage[]
  /** Latest eligible messages, chronological. */
  recent: SelectedHistoryMessage[]
  /** Latest keyword-matched messages, chronological. */
  related: SelectedHistoryMessage[]
}

const DEFAULT_LIMIT = 20

interface Candidate {
  sessionId: string
  messageId: number
  senderId: string
  speaker: string
  role: HistoryRole
  timestamp: number
  content: string
  hasReply?: true
  order: number
}

function normalizeId(value: unknown): string | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? String(value) : undefined
  }
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed || undefined
}

function normalizeLimit(value: number | undefined, name: string): number {
  if (value === undefined) return DEFAULT_LIMIT
  if (!Number.isInteger(value) || value < 0) throw new RangeError(`${name} must be a non-negative integer`)
  return value
}

function foldKeyword(value: string): string {
  return value.normalize('NFKC').toLowerCase()
}

// For matching only. Preserve whitespace boundaries and never rewrite approved originals.
export function stripComparisonFormatting(text: string): string {
  return text.replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]|(?!\s)\p{Cc}/gu, '')
}

export function isQuotableContent(value: unknown): value is string {
  return typeof value === 'string' && /\S/u.test(stripComparisonFormatting(value))
}

function isUsableSpeaker(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

/**
 * Select reply context without guessing identity by display name.
 *
 * A message is eligible only when its session, sender, message id, speaker, timestamp, and
 * quotable text are all present, it belongs to the target session, and its sender id is either
 * meId or otherId. Same-named senders with another id, other sessions, and rows missing any
 * identifier are dropped. Rows that duplicate a message id within the session are ambiguous and
 * dropped together. Eligible rows are ordered by timestamp (input order breaks ties); recent and
 * related picks are taken from the end, then returned in chronological order.
 */
export function selectHistory(input: HistorySelectionInput): HistorySelection {
  const sessionId = normalizeId(input.sessionId)
  if (!sessionId) throw new Error('sessionId is required')
  const meId = normalizeId(input.meId)
  const otherId = normalizeId(input.otherId)
  if (!meId || !otherId) throw new Error('meId and otherId are required')
  if (meId === otherId) throw new Error('meId and otherId must differ')
  const recentLimit = normalizeLimit(input.recentLimit, 'recentLimit')
  const relatedLimit = normalizeLimit(input.relatedLimit, 'relatedLimit')
  const keywords = Array.from(
    new Set((input.keywords ?? []).map(foldKeyword).filter((keyword) => keyword.trim().length > 0))
  )

  const grouped = new Map<number, Candidate[]>()
  input.messages.forEach((message, order) => {
    const messageSession = normalizeId(message.sessionId)
    if (messageSession !== sessionId) return
    const messageId = message.messageId
    if (typeof messageId !== 'number' || !Number.isInteger(messageId) || messageId <= 0) return
    const senderId = normalizeId(message.senderId)
    if (!senderId) return
    const role: HistoryRole | undefined = senderId === meId ? 'me' : senderId === otherId ? 'other' : undefined
    if (!role) return
    const speaker = message.speaker
    if (!isUsableSpeaker(speaker)) return
    const timestamp = message.timestamp
    if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) return
    const content = message.content
    if (!isQuotableContent(content)) return
    const candidate: Candidate = {
      sessionId,
      messageId,
      senderId,
      speaker,
      role,
      timestamp,
      content,
      order,
    }
    if (message.hasReply) candidate.hasReply = true
    const rows = grouped.get(candidate.messageId)
    if (rows) rows.push(candidate)
    else grouped.set(candidate.messageId, [candidate])
  })

  const eligible: Candidate[] = []
  for (const rows of grouped.values()) {
    if (rows.length === 1) eligible.push(rows[0])
  }
  eligible.sort((left, right) => left.timestamp - right.timestamp || left.order - right.order)

  const recentIds = input.recentIds
  const pool = recentIds ? eligible.filter((row) => recentIds.has(row.messageId)) : eligible
  const recent = recentLimit === 0 ? [] : pool.slice(-recentLimit)
  const foldedKeywords = keywords.map((keyword) => keyword.trim())
  const relatedMatches =
    relatedLimit === 0 || foldedKeywords.length === 0
      ? []
      : eligible.filter((candidate) => {
          const text = foldKeyword(candidate.content)
          return foldedKeywords.some((keyword) => text.includes(keyword))
        })
  const related = relatedLimit === 0 ? [] : relatedMatches.slice(Math.max(0, relatedMatches.length - relatedLimit))

  const matched = new Map<number, Set<HistoryMatch>>()
  for (const candidate of recent) {
    const set = matched.get(candidate.messageId) ?? new Set<HistoryMatch>()
    set.add('recent')
    matched.set(candidate.messageId, set)
  }
  for (const candidate of related) {
    const set = matched.get(candidate.messageId) ?? new Set<HistoryMatch>()
    set.add('related')
    matched.set(candidate.messageId, set)
  }

  const messages: SelectedHistoryMessage[] = eligible
    .filter((candidate) => matched.has(candidate.messageId))
    .map((candidate) => {
      const matches = matched.get(candidate.messageId) ?? new Set<HistoryMatch>()
      return {
        sessionId: candidate.sessionId,
        messageId: candidate.messageId,
        senderId: candidate.senderId,
        speaker: candidate.speaker,
        role: candidate.role,
        timestamp: candidate.timestamp,
        content: candidate.content,
        ...(candidate.hasReply ? { hasReply: candidate.hasReply } : {}),
        matches: (['recent', 'related'] as const).filter((kind) => matches.has(kind)),
      }
    })

  return {
    ...(input.manualEntry ? { manualEntry: true as const } : {}),
    messages,
    recent: messages.filter((message) => message.matches.includes('recent')),
    related: messages.filter((message) => message.matches.includes('related')),
  }
}
