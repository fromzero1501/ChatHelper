// SPDX-License-Identifier: AGPL-3.0-only
import type { EvidenceMessage } from './evidence'
import { reviewObservations, type Observation, type PersonScope } from './profile'

export interface ReviewDecision extends PersonScope {
  observation: Observation
  action: 'reject' | 'correct'
  correction?: string
}

// Match the exact supporting messages rather than a generated label or display name.
function fingerprint(observation: Observation) {
  return JSON.stringify(
    observation.citations
      .map(({ sessionId, speaker, messageId, quote }) => JSON.stringify([sessionId, speaker, messageId, quote]))
      .sort()
  )
}

export function reviewedProfile(
  scope: PersonScope,
  messages: readonly EvidenceMessage[],
  proposals: readonly Observation[],
  decisions: readonly ReviewDecision[]
) {
  const proposed = reviewObservations(scope, messages, proposals)
  const overrides = new Map<string, ReviewDecision>()
  for (const decision of decisions) {
    if (decision.sessionId !== scope.sessionId || decision.speaker !== scope.speaker) continue
    if (decision.action !== 'reject' && decision.action !== 'correct') continue
    const [checked] = reviewObservations(scope, messages, [decision.observation])
    if (checked) overrides.set(fingerprint(checked), decision)
  }
  const visible: Array<Observation & { kind: 'inference' | 'correction' }> = []
  const shown = new Set<string>()
  for (const entry of proposed) {
    const key = fingerprint(entry)
    if (shown.has(key)) continue
    shown.add(key)
    const decision = overrides.get(key)
    if (!decision) {
      visible.push(entry)
      continue
    }
    if (decision.action === 'reject') continue
    const summary = typeof decision.correction === 'string' ? decision.correction.trim() : ''
    if (summary) visible.push({ kind: 'correction', summary, citations: entry.citations })
  }
  return visible
}
