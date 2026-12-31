// SPDX-License-Identifier: AGPL-3.0-only

import { isQuotableContent } from './history.ts'

export interface EvidenceMessage {
  sessionId: string
  speaker: string
  messageId: number
  content: string | null
}

export interface EvidenceCitation {
  sessionId: string
  speaker: string
  messageId: number
  quote: string
}

export type EvidenceRejection =
  | 'invalid_citation'
  | 'message_not_found'
  | 'ambiguous_message'
  | 'speaker_mismatch'
  | 'quote_mismatch'

export type EvidenceVerification = { ok: true; message: EvidenceMessage } | { ok: false; reason: EvidenceRejection }

function isNonEmptyText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

/**
 * Verify that a citation names exactly one message by session, speaker, and message id,
 * and that its quote appears verbatim as one contiguous span of that message.
 */
export function verifyEvidence(citation: EvidenceCitation, messages: readonly EvidenceMessage[]): EvidenceVerification {
  if (
    !isNonEmptyText(citation.sessionId) ||
    !isNonEmptyText(citation.speaker) ||
    !Number.isInteger(citation.messageId) ||
    !isQuotableContent(citation.quote)
  ) {
    return { ok: false, reason: 'invalid_citation' }
  }

  const targets = messages.filter(
    (message) => message.sessionId === citation.sessionId && message.messageId === citation.messageId
  )
  if (targets.length === 0) return { ok: false, reason: 'message_not_found' }
  if (targets.length > 1) return { ok: false, reason: 'ambiguous_message' }

  const message = targets[0]
  if (message.speaker !== citation.speaker) return { ok: false, reason: 'speaker_mismatch' }
  if (typeof message.content !== 'string' || !message.content.includes(citation.quote)) {
    return { ok: false, reason: 'quote_mismatch' }
  }
  return { ok: true, message }
}
