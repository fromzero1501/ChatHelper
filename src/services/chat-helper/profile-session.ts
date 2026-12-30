// SPDX-License-Identifier: AGPL-3.0-only
import type { SelectedHistoryMessage } from './history'
import { isProfileSource } from './preview'
import type { Observation, PersonScope } from './profile'
import { reviewedProfile, type ReviewDecision } from './profile-review'

export interface ProfileTarget {
  sessionId: string
  meId: string | number
  otherId: string | number
}

function stableId(id: string | number) {
  if (typeof id === 'number' && Number.isSafeInteger(id)) return `number:${id}`
  if (typeof id === 'string' && id.trim()) return `string:${id}`
  throw new Error('请指定发言人。')
}

// Never use a display name as the key, even when the current view contains only one match.
export function profileScope(target: ProfileTarget): PersonScope {
  if (!target.sessionId.trim() || String(target.meId) === String(target.otherId)) throw new Error('请核对会话和双方身份。')
  stableId(target.meId)
  return { sessionId: target.sessionId, speaker: stableId(target.otherId) }
}

export function profileSources(target: ProfileTarget, selection: readonly SelectedHistoryMessage[]) {
  const scope = profileScope(target)
  const seen = new Set<number>()
  const ambiguous = new Set<number>()
  for (const row of selection) {
    if (row.sessionId !== scope.sessionId) continue
    if (seen.has(row.messageId)) ambiguous.add(row.messageId)
    seen.add(row.messageId)
  }
  return selection
    .filter((row) =>
      row.sessionId === scope.sessionId &&
      isProfileSource(row) &&
      String(row.senderId) === String(target.otherId) &&
      Number.isSafeInteger(row.messageId) && row.messageId > 0 &&
      !ambiguous.has(row.messageId) &&
      typeof row.content === 'string' && !!row.content.trim()
    )
    .map(({ messageId, content }) => ({ ...scope, messageId, content }))
}

export function materializeProfile(
  target: ProfileTarget,
  selection: readonly SelectedHistoryMessage[],
  observations: readonly Observation[],
  decisions: readonly ReviewDecision[]
) {
  return reviewedProfile(profileScope(target), profileSources(target, selection), observations, decisions)
}

// Rebind anonymous model citations only to consented rows from the active pair.
export function bindObservations(
  target: ProfileTarget,
  rows: readonly SelectedHistoryMessage[],
  approved: readonly number[],
  items: readonly { summary: string; citations: readonly { messageId: number; quote: string }[] }[]
) {
  const scope = profileScope(target)
  const allowed = new Set(approved)
  const observations = items.map(({ summary, citations }) => ({
    summary,
    citations: citations.map(({ messageId, quote }) => ({ ...scope, messageId, quote })),
  }))
  return materializeProfile(target, rows.filter((row) => allowed.has(row.messageId)), observations, [])
}
