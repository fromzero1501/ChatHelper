// SPDX-License-Identifier: AGPL-3.0-only
import { isQuotableContent } from './history.ts'
import type { Observation } from './profile'
import type { ReviewDecision } from './profile-review'
import type { ProfileTarget } from './profile-session'

export type ReviewVaultTarget = ProfileTarget & {
  /** Omitted only for excerpt-only records created before full-text matching. */
  originals?: ReadonlyMap<number, string>
}
export type ReviewVaultStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/** Only the user's explicit review action is stored; source text, identifiers, quotes, and model summaries are not. */
export type StoredReviewDecision = { action: 'reject' } | { action: 'correct'; correction: string }

export interface ReviewVault {
  /** Callers must ask for confirmation in the UI before saving explicit handwritten correction text. */
  save(target: ReviewVaultTarget, decision: ReviewDecision, stillCurrent?: () => boolean): Promise<void>
  /** Reads one digest key. Only a missing record returns null; unreadable records reject. */
  load(
    target: ReviewVaultTarget,
    observation: Observation,
    stillCurrent?: () => boolean
  ): Promise<StoredReviewDecision | null>
  /** Removes exactly one record by its digest key. */
  delete(target: ReviewVaultTarget, observation: Observation): Promise<void>
}

/** Excerpt-only decisions remain removable, but never substitute for a full-text match. */
export async function loadStoredReviews(
  vault: ReviewVault,
  target: ReviewVaultTarget & { originals: ReadonlyMap<number, string> },
  observation: Observation,
  stillCurrent: () => boolean = () => true
): Promise<{ decision: StoredReviewDecision | null; legacyDecision: StoredReviewDecision | null }> {
  const { sessionId, meId, otherId } = target
  const cancelled = { decision: null, legacyDecision: null }
  const decision = await vault.load(target, observation, stillCurrent)
  if (!stillCurrent()) return cancelled
  try {
    const legacyDecision = await vault.load({ sessionId, meId, otherId }, observation, stillCurrent)
    return stillCurrent() ? { decision, legacyDecision } : cancelled
  } catch (cause) {
    if (!stillCurrent()) return cancelled
    // A damaged older entry must not hide an independently verified correction.
    if (!decision) throw cause
    return { decision, legacyDecision: null }
  }
}

/** A failed deletion rejects. A failed lookup after deletion must not imply the decision still exists. */
export async function revokeStoredReview(
  vault: ReviewVault,
  target: ReviewVaultTarget & { originals: ReadonlyMap<number, string> },
  observation: Observation,
  kind: 'current' | 'legacy',
  stillCurrent: () => boolean = () => true
): Promise<{ legacyDecision: StoredReviewDecision | null; lookupFailed?: boolean }> {
  const { sessionId, meId, otherId } = target
  const legacy = { sessionId, meId, otherId }
  if (kind === 'legacy') {
    await vault.delete(legacy, observation)
    return { legacyDecision: null }
  }
  await vault.delete(target, observation)
  if (!stillCurrent()) return { legacyDecision: null }
  try {
    const legacyDecision = await vault.load(legacy, observation, stillCurrent)
    return { legacyDecision: stillCurrent() ? legacyDecision : null }
  } catch {
    return { legacyDecision: null, lookupFailed: true }
  }
}

const KEY_PREFIX = 'chat-helper.review-vault.v1.'
const KEY_DOMAIN = 'chat-helper.review-vault.v1'

interface Scope {
  sessionId: string
  meId: string
  otherId: string
  speaker: string
}

function stableId(id: string | number, name: string): string {
  if (typeof id === 'number' && Number.isSafeInteger(id)) return `number:${id}`
  if (typeof id === 'string' && id.trim()) return `string:${id}`
  throw new Error(`${name} must be a stable id`)
}

// The two stable ids and the session id define the isolation boundary; display names never do.
function scopeOf(target: ReviewVaultTarget): Scope {
  if (!target || typeof target.sessionId !== 'string' || !target.sessionId.trim()) {
    throw new Error('sessionId is required')
  }
  if (String(target.meId) === String(target.otherId)) throw new Error('meId and otherId must differ')
  const meId = stableId(target.meId, 'meId')
  const otherId = stableId(target.otherId, 'otherId')
  return { sessionId: target.sessionId, meId, otherId, speaker: otherId }
}

// Canonicalize only the supporting citations, never the model-generated summary.
function evidenceLines(scope: Scope, observation: Observation, originals?: ReadonlyMap<number, string>): string[] {
  if (!observation || typeof observation.summary !== 'string' || !observation.summary.trim()) {
    throw new Error('observation.summary is required')
  }
  if (!Array.isArray(observation.citations)) throw new Error('observation.citations is required')
  const byMessage = new Map<number, string>()
  for (const citation of observation.citations) {
    if (
      !citation ||
      citation.sessionId !== scope.sessionId ||
      citation.speaker !== scope.speaker ||
      !Number.isSafeInteger(citation.messageId) ||
      typeof citation.quote !== 'string' ||
      !citation.quote.trim()
    ) {
      throw new Error('observation citation does not match the review scope')
    }
    if (!byMessage.has(citation.messageId)) {
      const fields = [citation.sessionId, citation.speaker, citation.messageId, citation.quote]
      if (originals) {
        const original = originals.get(citation.messageId)
        if (typeof original !== 'string' || !original.includes(citation.quote)) {
          throw new Error('Review source is missing or does not contain the citation')
        }
        // Full text contributes to the digest only, not the stored decision.
        fields.push(original)
      }
      byMessage.set(citation.messageId, JSON.stringify(fields))
    }
  }
  if (byMessage.size < 2) throw new Error('observation must cite at least two distinct messages')
  return [...byMessage.values()].sort()
}

function payloadFor(scope: Scope, lines: readonly string[]): string {
  return JSON.stringify([KEY_DOMAIN, scope.sessionId, scope.meId, scope.otherId, lines])
}

function readPayload(target: ReviewVaultTarget, observation: Observation): string {
  const scope = scopeOf(target)
  return payloadFor(scope, evidenceLines(scope, observation, target.originals))
}

function saveSnapshot(target: ReviewVaultTarget, decision: ReviewDecision) {
  const scope = scopeOf(target)
  if (!decision || decision.sessionId !== scope.sessionId || decision.speaker !== scope.speaker) {
    throw new Error('review decision does not match the target scope')
  }
  if (decision.action !== 'reject' && decision.action !== 'correct') throw new Error('invalid review action')
  const payload = payloadFor(scope, evidenceLines(scope, decision.observation, target.originals))
  if (decision.action === 'reject') return { payload, raw: JSON.stringify({ v: 1, action: 'reject' }) }
  if (!isQuotableContent(decision.correction)) {
    throw new Error('correction is required for a correction decision')
  }
  return {
    payload,
    raw: JSON.stringify({ v: 1, action: 'correct', correction: decision.correction.trim() }),
  }
}

function parseStored(raw: string): StoredReviewDecision | null {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (record.v !== 1) return null
  const keys = Object.keys(record)
  if (record.action === 'reject') {
    if (keys.some((key) => key !== 'v' && key !== 'action')) return null
    return { action: 'reject' }
  }
  if (record.action === 'correct') {
    if (keys.some((key) => key !== 'v' && key !== 'action' && key !== 'correction')) return null
    if (typeof record.correction !== 'string' || !record.correction.trim()) return null
    return { action: 'correct', correction: record.correction }
  }
  return null
}

async function sha256Hex(text: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) throw new Error('Web Crypto SHA-256 is unavailable')
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function keyFor(payload: string): Promise<string> {
  return `${KEY_PREFIX}${await sha256Hex(payload)}`
}

interface VaultState {
  tail: Promise<void>
}

const vaultStates = new WeakMap<ReviewVaultStorage, VaultState>()

// Serialize operations per injected storage so an older pending hash cannot commit after a newer action.
function serialized<T>(storage: ReviewVaultStorage, task: () => Promise<T>): Promise<T> {
  let state = vaultStates.get(storage)
  if (!state) {
    state = { tail: Promise.resolve() }
    vaultStates.set(storage, state)
  }
  const result = state.tail.then(task)
  state.tail = result.then(
    () => undefined,
    () => undefined
  )
  return result
}

export function createReviewVault(storage: ReviewVaultStorage): ReviewVault {
  return {
    async save(target, decision, stillCurrent) {
      const { payload, raw } = saveSnapshot(target, decision)
      return serialized(storage, async () => {
        const key = await keyFor(payload)
        if (stillCurrent && !stillCurrent()) return
        storage.setItem(key, raw)
      })
    },
    async load(target, observation, stillCurrent) {
      const payload = readPayload(target, observation)
      return serialized(storage, async () => {
        const key = await keyFor(payload)
        if (stillCurrent && !stillCurrent()) return null
        const raw = storage.getItem(key)
        if (raw === null) return null
        const decision = parseStored(raw)
        if (!decision) throw new Error('Invalid stored review decision')
        return decision
      })
    },
    async delete(target, observation) {
      const payload = readPayload(target, observation)
      return serialized(storage, async () => {
        const key = await keyFor(payload)
        storage.removeItem(key)
      })
    },
  }
}
