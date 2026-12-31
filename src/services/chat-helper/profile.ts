// SPDX-License-Identifier: AGPL-3.0-only
import { verifyEvidence, type EvidenceCitation, type EvidenceMessage } from './evidence.ts'
import { stripComparisonFormatting } from './history.ts'

export interface PersonScope {
  sessionId: string
  speaker: string
}

export interface Observation {
  summary: string
  citations: readonly EvidenceCitation[]
}

export interface ReviewedObservation extends Observation {
  kind: 'inference'
  distinctMessages: number
}

// Compare originals only for independence. Keep exact text for approval and citation checks.
export function profileSourceKey(content: string): string {
  return stripComparisonFormatting(content).trim()
}

// Verification establishes attribution, not the truth of a psychological conclusion.
export function reviewObservations(
  scope: PersonScope,
  messages: readonly EvidenceMessage[],
  observations: readonly Observation[]
): ReviewedObservation[] {
  if (!scope.sessionId.trim() || !scope.speaker.trim()) return []
  const result: ReviewedObservation[] = []
  const seen = new Set<string>()
  for (const item of observations) {
    if (!item || typeof item.summary !== 'string' || !Array.isArray(item.citations)) continue
    const summary = item.summary.trim()
    if (!summary || seen.has(summary) || item.citations.length < 2) continue
    const matched = new Map<number, EvidenceCitation>()
    const originals = new Set<string>()
    let invalid = false
    for (const citation of item.citations) {
      if (
        !citation ||
        citation.sessionId !== scope.sessionId ||
        citation.speaker !== scope.speaker ||
        typeof citation.quote !== 'string' ||
        !Number.isSafeInteger(citation.messageId)
      ) {
        invalid = true
        break
      }
      const evidence = verifyEvidence(citation, messages)
      if (!evidence.ok || evidence.message.content === null) {
        invalid = true
        break
      }
      // Validate every citation, including copies. Only full source texts count independently.
      const original = profileSourceKey(evidence.message.content)
      if (!originals.has(original)) {
        originals.add(original)
        matched.set(citation.messageId, {
          sessionId: scope.sessionId,
          speaker: scope.speaker,
          messageId: citation.messageId,
          quote: citation.quote,
        })
      }
    }
    if (invalid || matched.size < 2) continue
    seen.add(summary)
    result.push({ kind: 'inference', summary, distinctMessages: matched.size, citations: [...matched.values()] })
  }
  return result
}
