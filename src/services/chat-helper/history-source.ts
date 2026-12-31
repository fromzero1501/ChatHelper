// SPDX-License-Identifier: AGPL-3.0-only

import { selectHistory, type HistoryMessage, type HistorySelection } from './history.ts'
import type { DataAdapter } from '../data/types.ts'
import type { MessageAdapter, MessageRecord, SearchResult } from '../message/types.ts'

type SessionRecord = NonNullable<Awaited<ReturnType<DataAdapter['getSession']>>>
type MemberRecord = Awaited<ReturnType<DataAdapter['getMembers']>>[number]

export interface HistoryMemberChoice {
  /** Stable member platform id; pass back unchanged as meId or otherId. */
  id: string
  /** Session-local member row id, useful for telling same-named members apart in the picker. */
  memberId: number
  name: string
  messageCount: number
}

export interface SessionHistoryPreviewRequest {
  sessionId: string
  meId?: string | null
  otherId?: string | null
  keywords?: readonly string[]
  recentLimit?: number
  relatedLimit?: number
}

export type HistoryIdentitySide = 'me' | 'other'

export type SessionHistoryPreviewResult =
  | {
      status: 'ready'
      sessionId: string
      meId: string
      otherId: string
      selection: HistorySelection
      /** At least one sparse local window ended with unread rows. */
      limited?: true
    }
  | {
      status: 'needs_selection'
      sessionId: string
      missing: readonly HistoryIdentitySide[]
      candidates: readonly HistoryMemberChoice[]
    }
  | {
      status: 'session_not_found'
      sessionId: string
    }

/**
 * Reads through the existing app data and message services instead of defining
 * another query contract. Only getSession/getMembers and the two message reads
 * used for a preview are required.
 */
export interface HistoryPreviewServices {
  readonly data: Pick<DataAdapter, 'getSession' | 'getMembers'>
  readonly messages: Pick<MessageAdapter, 'getAllRecentMessages' | 'searchMessages'>
}

const DEFAULT_LIMIT = 20
// Both queries include media and messages from other participants.
const FETCH_FACTOR = 4

function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeLimit(value: number | undefined, name: string): number {
  if (value === undefined) return DEFAULT_LIMIT
  if (!Number.isInteger(value) || value < 0) throw new RangeError(`${name} must be a non-negative integer`)
  return value
}

function memberStableId(member: MemberRecord): string {
  return normalizeText(member.platformId)
}

function memberName(member: MemberRecord): string {
  return (
    normalizeText(member.groupNickname) ||
    normalizeText(member.accountName) ||
    memberStableId(member) ||
    `member:${member.id}`
  )
}

function choicesFrom(members: readonly MemberRecord[]): HistoryMemberChoice[] {
  const choices: HistoryMemberChoice[] = []
  for (const member of members) {
    const id = memberStableId(member)
    if (!id) continue
    choices.push({ id, memberId: member.id, name: memberName(member), messageCount: member.messageCount })
  }
  return choices
}

function uniqueMemberFor(members: readonly MemberRecord[], id: string): MemberRecord | undefined {
  if (!id) return undefined
  const matches = members.filter((member) => memberStableId(member) === id)
  return matches.length === 1 ? matches[0] : undefined
}

function resolveIdentity(
  session: SessionRecord,
  members: readonly MemberRecord[],
  request: SessionHistoryPreviewRequest
): { meId: string; otherId: string; missing: HistoryIdentitySide[] } {
  const requestedMe = normalizeText(request.meId)
  const requestedOther = normalizeText(request.otherId)
  if (requestedMe && requestedOther && requestedMe === requestedOther) {
    throw new Error('meId and otherId must differ')
  }

  let meId = ''
  if (requestedMe) {
    if (uniqueMemberFor(members, requestedMe)) meId = requestedMe
  } else {
    const ownerId = normalizeText(session.ownerId)
    if (session.ownerStatus === 'resolved' && !session.ownerExcluded && uniqueMemberFor(members, ownerId)) {
      meId = ownerId
    }
  }

  let otherId = ''
  if (requestedOther) {
    if (uniqueMemberFor(members, requestedOther)) otherId = requestedOther
  } else if (String(session.type) === 'private' && meId) {
    const others = members.filter((member) => {
      const id = memberStableId(member)
      return id && id !== meId
    })
    if (others.length === 1) otherId = memberStableId(others[0])
  }

  if (meId && otherId && meId === otherId) throw new Error('meId and otherId must differ')

  const missing: HistoryIdentitySide[] = []
  if (!meId) missing.push('me')
  if (!otherId) missing.push('other')
  return { meId, otherId, missing }
}

// Only the presence of a linked reply matters for attribution. Keep its details local.
function hasReply(row: MessageRecord): boolean {
  return !!(row.replyToMessageId || row.replyToContent || row.replyToSenderName)
}

function sameMessageRow(left: MessageRecord, right: MessageRecord): boolean {
  return (
    left.id === right.id &&
    left.senderId === right.senderId &&
    left.senderPlatformId === right.senderPlatformId &&
    left.senderName === right.senderName &&
    left.timestamp === right.timestamp &&
    left.content === right.content &&
    hasReply(left) === hasReply(right)
  )
}

// MessageType.TEXT in packages/shared-types. Other types may carry notices,
// recalled content or serialized quotes under a real participant’s account.
const TEXT_MESSAGE_TYPE = 0

function mergeRows(...groups: readonly (readonly MessageRecord[])[]): MessageRecord[] {
  // Resolve conflicts before filtering: an unusable copy must not make an older one look unique.
  const byId = new Map<number, MessageRecord | null>()
  for (const group of groups) {
    for (const row of group) {
      const previous = byId.get(row.id)
      if (previous === null) continue
      if (row.type !== TEXT_MESSAGE_TYPE || (previous && !sameMessageRow(previous, row))) {
        byId.set(row.id, null)
      } else if (!previous) {
        byId.set(row.id, row)
      }
    }
  }
  // Search has no tie breaker. Match the recent query’s chronological (timestamp, id) order
  // before selectHistory uses input position to break ties and trim each window.
  return [...byId.values()]
    .filter((row): row is MessageRecord => row !== null)
    .sort((a, b) => a.timestamp - b.timestamp || a.id - b.id)
}

function toHistoryMessages(sessionId: string, rows: readonly MessageRecord[]): HistoryMessage[] {
  return rows.map((row) => ({
    sessionId,
    messageId: row.id,
    senderId: row.senderPlatformId,
    speaker: row.senderName,
    timestamp: row.timestamp,
    content: row.content,
    ...(hasReply(row) ? { hasReply: true as const } : {}),
  }))
}

function requestKeywords(keywords: readonly string[] | undefined): string[] {
  return (keywords ?? []).map((keyword) => normalizeText(keyword)).filter(Boolean)
}

/**
 * Load a per-session history preview through the existing data/message services
 * and select it with selectHistory. Identity is never guessed from display names:
 * meId comes from an explicit choice or a resolved session owner, and otherId
 * comes from an explicit choice or a private chat's single remaining member.
 * When a side cannot be proven, the result asks the caller to make the user pick
 * from candidates and no message rows are read. This function does not call any
 * model or send anything anywhere.
 */
export async function loadSessionHistoryPreview(
  request: SessionHistoryPreviewRequest,
  services: HistoryPreviewServices,
  isCurrent: () => boolean = () => true
): Promise<SessionHistoryPreviewResult> {
  const sessionId = normalizeText(request?.sessionId)
  if (!sessionId) throw new Error('sessionId is required')
  const recentLimit = normalizeLimit(request.recentLimit, 'recentLimit')
  const relatedLimit = normalizeLimit(request.relatedLimit, 'relatedLimit')

  const ensureCurrent = () => {
    if (!isCurrent()) throw new Error('Preview changed')
  }
  ensureCurrent()
  const session = await services.data.getSession(sessionId)
  ensureCurrent()
  if (!session) return { status: 'session_not_found', sessionId }

  const members = await services.data.getMembers(sessionId)
  ensureCurrent()
  const identity = resolveIdentity(session, members, request)
  if (identity.missing.length > 0) {
    return {
      status: 'needs_selection',
      sessionId,
      missing: identity.missing,
      candidates: choicesFrom(members),
    }
  }

  const keywords = requestKeywords(request.keywords)
  let limited = false
  const previous: MessageRecord[] = []
  const disappeared = new Set<number>()
  const select = (recent: MessageRecord[], related: MessageRecord[]) => {
    const rows = mergeRows(recent, related, previous).filter((row) => !disappeared.has(row.id))
    const recentIds = new Set(recent.map((row) => row.id))
    return selectHistory({
      sessionId,
      meId: identity.meId,
      otherId: identity.otherId,
      messages: toHistoryMessages(sessionId, rows),
      recentIds,
      recentLimit,
      relatedLimit,
      keywords,
    })
  }

  // Neither query provides a stable cursor. Widen just once, retaining earlier conflicts
  // for validation only. A row dropped from a wider snapshot cannot authorize an old copy.
  async function readWindow(
    limit: number,
    read: (size: number) => Promise<SearchResult>,
    selected: (rows: MessageRecord[]) => number
  ): Promise<MessageRecord[]> {
    if (!limit) return []
    const size = limit * FETCH_FACTOR
    const { messages, total } = await read(size)
    ensureCurrent()
    const wider = Math.min(total, size * FETCH_FACTOR, 320)
    if (selected(messages) >= limit) return messages
    if (messages.length < size || wider <= size) {
      if (messages.length < total) limited = true
      return messages
    }

    const next = await read(wider)
    ensureCurrent()
    const ids = new Set(next.messages.map((row) => row.id))
    for (const row of messages) {
      if (!ids.has(row.id)) disappeared.add(row.id)
      else previous.push(row)
    }
    if (next.messages.length < next.total && selected(next.messages) < limit) limited = true
    return next.messages
  }

  const recent = await readWindow(
    recentLimit,
    (size) => services.messages.getAllRecentMessages(sessionId, undefined, size),
    (rows) => select(rows, []).recent.length
  )
  ensureCurrent()
  const related = await readWindow(
    keywords.length ? relatedLimit : 0,
    (size) => services.messages.searchMessages(sessionId, keywords, undefined, size, 0),
    (rows) => select(recent, rows).related.length
  )
  ensureCurrent()
  const selection = select(recent, related)

  return {
    status: 'ready',
    sessionId,
    meId: identity.meId,
    otherId: identity.otherId,
    selection,
    ...(limited ? { limited: true as const } : {}),
  }
}
