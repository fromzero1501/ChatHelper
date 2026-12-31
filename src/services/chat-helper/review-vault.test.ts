// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import test from 'node:test'
import type { Observation } from './profile'
import type { ReviewDecision } from './profile-review'
import {
  createReviewVault,
  loadStoredReviews,
  revokeStoredReview,
  type ReviewVaultStorage,
  type ReviewVaultTarget,
} from './review-vault.ts'

function memoryStorage() {
  const data = new Map<string, string>()
  const calls: string[] = []
  const storage: ReviewVaultStorage = {
    getItem(key) {
      calls.push(`get:${key}`)
      return data.get(key) ?? null
    },
    setItem(key, value) {
      calls.push(`set:${key}`)
      data.set(key, value)
    },
    removeItem(key) {
      calls.push(`remove:${key}`)
      data.delete(key)
    },
  }
  return { storage, data, calls }
}

function speakerOf(target: ReviewVaultTarget): string {
  return typeof target.otherId === 'number' ? `number:${target.otherId}` : `string:${target.otherId}`
}

function observationFor(target: ReviewVaultTarget, summary = '对方偏好先核对再下单'): Observation {
  const speaker = speakerOf(target)
  return {
    summary,
    citations: [
      { sessionId: target.sessionId, speaker, messageId: 11, quote: '先发清单我看看' },
      { sessionId: target.sessionId, speaker, messageId: 12, quote: '别急着付款' },
    ],
  }
}

function decisionFor(
  target: ReviewVaultTarget,
  action: 'reject' | 'correct',
  correction?: string,
  observation = observationFor(target)
): ReviewDecision {
  return {
    sessionId: target.sessionId,
    speaker: speakerOf(target),
    observation,
    action,
    ...(correction === undefined ? {} : { correction }),
  }
}

const target: ReviewVaultTarget = { sessionId: 'chat-a', meId: 1, otherId: 2 }

test('an older review can be removed without first undoing a current correction', async () => {
  const { storage, data } = memoryStorage()
  const vault = createReviewVault(storage)
  const observation = observationFor(target)
  const originals = new Map(observation.citations.map((c) => [c.messageId, c.quote] as const))
  const current = { ...target, originals }
  const load = () => loadStoredReviews(vault, current, observation)
  await vault.save(target, decisionFor(target, 'reject'))
  const [legacyKey] = data.keys()
  const correction = '仅核对规格'
  await vault.save(current, decisionFor(target, 'correct', correction))
  const decision = { action: 'correct', correction }
  assert.deepEqual(await load(), { decision, legacyDecision: { action: 'reject' } })
  await revokeStoredReview(vault, current, observation, 'legacy')
  assert.deepEqual(await load(), { decision, legacyDecision: null })
  assert.ok(legacyKey)
  data.set(legacyKey, '{')
  assert.deepEqual(await load(), { decision, legacyDecision: null })
  await vault.delete(current, observation)
  await assert.rejects(load())
})

test('undo reveals only the matching older review and never removes a newer correction', async () => {
  const { storage, data } = memoryStorage()
  const vault = createReviewVault(storage)
  const observation = observationFor(target)
  const originals = new Map(observation.citations.map((c) => [c.messageId, c.quote] as const))
  const current = { ...target, originals }
  const older = decisionFor(target, 'correct', '仅供核对')
  await vault.save(target, older)
  await vault.save(current, decisionFor(target, 'reject'))
  const undo = (kind: 'current' | 'legacy') => revokeStoredReview(vault, current, observation, kind)
  assert.deepEqual(await undo('current'), { legacyDecision: { action: 'correct', correction: '仅供核对' } })
  assert.equal(await vault.load(current, observation), null)
  await vault.save(current, decisionFor(target, 'correct', '保留当前更正'))
  const remove = storage.removeItem
  storage.removeItem = () => {
    throw new Error('Storage unavailable')
  }
  await assert.rejects(undo('legacy'))
  assert.equal(data.size, 2)
  storage.removeItem = remove
  assert.deepEqual(await undo('legacy'), { legacyDecision: null })
  assert.equal(await vault.load(target, observation), null)
  assert.deepEqual(await vault.load(current, observation), { action: 'correct', correction: '保留当前更正' })
  assert.deepEqual(await undo('current'), { legacyDecision: null })
  assert.equal(data.size, 0)
})

test('undo distinguishes failed deletion from a failed follow-up lookup and respects withdrawal', async () => {
  const { storage } = memoryStorage()
  const vault = createReviewVault(storage)
  const observation = observationFor(target)
  const originals = new Map(observation.citations.map((c) => [c.messageId, c.quote] as const))
  const current = { ...target, originals }
  await vault.save(current, decisionFor(target, 'reject'))
  const get = storage.getItem
  let reads = 0
  storage.getItem = () => {
    reads++
    throw new Error('Read unavailable')
  }
  assert.deepEqual(await revokeStoredReview(vault, current, observation, 'current'), {
    legacyDecision: null,
    lookupFailed: true,
  })
  storage.getItem = get
  assert.equal(await vault.load(current, observation), null)
  await vault.save(current, decisionFor(target, 'reject'))
  reads = 0
  storage.getItem = (key) => {
    reads++
    return get(key)
  }
  await revokeStoredReview(vault, current, observation, 'current', () => false)
  assert.equal(reads, 0)
})

test('same excerpts in edited messages never inherit decisions for different originals', async () => {
  const { storage, data } = memoryStorage()
  const vault = createReviewVault(storage)
  const observation = observationFor(target)
  const originals = new Map<number, string>()
  for (const c of observation.citations) originals.set(c.messageId, `请核实：${c.quote}`)
  const current = { ...target, originals }
  await vault.save(target, decisionFor(target, 'reject'))
  assert.equal(await vault.load(current, observation), null)
  await vault.save(current, decisionFor(target, 'correct', '只核对规格'))
  const edited = { ...target, originals: new Map(originals) }
  edited.originals.set(11, '不用核实：先发清单我看看')
  assert.equal(await vault.load(edited, observation), null)
  await vault.save(edited, decisionFor(target, 'reject'))
  await vault.delete(edited, observation)
  const reordered = { ...observation, citations: [...observation.citations].reverse() }
  assert.deepEqual(await vault.load(current, reordered), { action: 'correct', correction: '只核对规格' })
  assert.deepEqual(await vault.load(target, observation), { action: 'reject' })
  edited.originals.delete(11)
  await assert.rejects(vault.load(edited, observation))
  edited.originals.set(11, '无关内容')
  await assert.rejects(vault.save(edited, decisionFor(target, 'reject')))
  assert.equal(data.size, 2)
  assert.doesNotMatch(JSON.stringify([...data]), /核实|先发清单|付款|偏好/)
})

test('an invisible correction cannot overwrite an existing handwritten decision', async () => {
  const store = memoryStorage()
  const vault = createReviewVault(store.storage)
  const original = '保留原来的更正 👩‍💻'
  await vault.save(target, decisionFor(target, 'correct', original))
  await assert.rejects(vault.save(target, decisionFor(target, 'correct', '\u200b\uFE0F')), /correction/)
  assert.deepEqual(await vault.load(target, observationFor(target)), { action: 'correct', correction: original })
})

test('stores only a digest key and explicit correction, isolated by session and both stable ids', async () => {
  const store = memoryStorage()
  const vault = createReviewVault(store.storage)
  const observation = observationFor(target)
  await vault.save(target, decisionFor(target, 'correct', '只是希望先核对配件'))
  assert.equal(store.data.size, 1)
  const entry = [...store.data.entries()][0]
  assert.ok(entry)
  const [key, raw] = entry
  assert.match(key, /^chat-helper\.review-vault\.v1\.[0-9a-f]{64}$/)
  for (const hidden of ['chat-a', 'number:1', 'number:2', '先发清单我看看', '别急着付款', '对方偏好先核对再下单']) {
    assert.equal(key.includes(hidden), false, hidden)
    assert.equal(raw.includes(hidden), false, hidden)
  }
  assert.deepEqual(JSON.parse(raw), { v: 1, action: 'correct', correction: '只是希望先核对配件' })

  const reordered: Observation = { summary: '另一个模型推测', citations: [...observation.citations].reverse() }
  assert.deepEqual(await vault.load(target, reordered), { action: 'correct', correction: '只是希望先核对配件' })

  const otherTargets: ReviewVaultTarget[] = [
    { ...target, sessionId: 'chat-b' },
    { ...target, meId: 3 },
    { ...target, otherId: 3 },
    { ...target, meId: 2, otherId: 1 },
  ]
  for (const other of otherTargets) {
    assert.equal(await vault.load(other, observationFor(other)), null)
  }

  const outsider = otherTargets[2]
  await vault.delete(outsider, observationFor(outsider))
  assert.deepEqual(await vault.load(target, observation), { action: 'correct', correction: '只是希望先核对配件' })
  await vault.delete(target, observation)
  assert.equal(await vault.load(target, observation), null)
  assert.equal(store.data.size, 0)
  assert.ok(store.calls.every((call) => /^(get|set|remove):chat-helper\.review-vault\.v1\.[0-9a-f]{64}$/.test(call)))
})

test('stores reject without correction and lets the latest explicit decision win for the same citations', async () => {
  const store = memoryStorage()
  const vault = createReviewVault(store.storage)
  const observation = observationFor(target)
  const rejected: ReviewDecision = { ...decisionFor(target, 'reject'), correction: '不应保存的手写内容' }
  await vault.save(target, rejected)
  const entry = [...store.data.entries()][0]
  assert.ok(entry)
  const [key, raw] = entry
  assert.deepEqual(JSON.parse(raw), { v: 1, action: 'reject' })
  assert.equal(raw.includes('不应保存的手写内容'), false)
  assert.deepEqual(await vault.load(target, observation), { action: 'reject' })

  const corrected = decisionFor(target, 'correct', '只是确认配件', observationFor(target, '不同模型推测'))
  await vault.save(target, corrected)
  assert.equal(store.data.size, 1)
  assert.equal(store.data.has(key), true)
  assert.deepEqual(await vault.load(target, observation), { action: 'correct', correction: '只是确认配件' })
})

test('rejects malformed scopes, decisions, and observations without writing', async () => {
  const store = memoryStorage()
  const vault = createReviewVault(store.storage)
  const base = decisionFor(target, 'correct', '这只是更正')
  const first = base.observation.citations[0]
  const second = base.observation.citations[1]
  const malformed: Array<[string, ReviewDecision]> = [
    ['session mismatch', { ...base, sessionId: 'chat-b' }],
    ['speaker mismatch', { ...base, speaker: 'number:3' }],
    ['invalid action', { ...base, action: 'ignore' as ReviewDecision['action'] }],
    ['missing correction', { ...base, correction: undefined }],
    ['blank correction', { ...base, correction: '   ' }],
    ['blank summary', { ...base, observation: { ...base.observation, summary: ' ' } }],
    ['one citation', { ...base, observation: { ...base.observation, citations: [first] } }],
    [
      'duplicate cited message',
      { ...base, observation: { ...base.observation, citations: [first, { ...second, messageId: first.messageId }] } },
    ],
    ['blank quote', { ...base, observation: { ...base.observation, citations: [first, { ...second, quote: ' ' }] } }],
    [
      'citation for another speaker',
      { ...base, observation: { ...base.observation, citations: [first, { ...second, speaker: 'number:3' }] } },
    ],
  ]
  for (const [label, decision] of malformed) {
    await assert.rejects(vault.save(target, decision), Error, label)
    assert.equal(store.data.size, 0, label)
  }

  const invalidTargets: Array<[string, ReviewVaultTarget]> = [
    ['blank session', { ...target, sessionId: ' ' }],
    ['equal ids as strings', { ...target, meId: '1', otherId: 1 }],
    ['fractional id', { ...target, meId: 1.5 }],
    ['blank id', { ...target, otherId: '' }],
  ]
  for (const [label, badTarget] of invalidTargets) {
    await assert.rejects(vault.save(badTarget, decisionFor(badTarget, 'correct', '更正')), Error, label)
    assert.equal(store.data.size, 0, label)
  }

  await assert.rejects(vault.load(target, { ...observationFor(target), summary: '' }), Error)
  await assert.rejects(vault.delete(target, { ...observationFor(target), citations: [first] }), Error)
  assert.equal(store.data.size, 0)
})

test('rejects corrupt stored records and keeps other records readable', async () => {
  const store = memoryStorage()
  const vault = createReviewVault(store.storage)
  const observation = observationFor(target)
  await vault.save(target, decisionFor(target, 'correct', '明确的更正'))
  const entry = [...store.data.entries()][0]
  assert.ok(entry)
  const [key, original] = entry
  const corrupt = [
    '',
    '{',
    'null',
    '[]',
    JSON.stringify({ v: 2, action: 'reject' }),
    JSON.stringify({ v: 1, action: 'unknown' }),
    JSON.stringify({ v: 1, action: 'correct' }),
    JSON.stringify({ v: 1, action: 'correct', correction: '   ' }),
    JSON.stringify({ v: 1, action: 'correct', correction: '\u200b\u2060\u2800' }),
    JSON.stringify({ v: 1, action: 'reject', correction: '暗藏原文' }),
    JSON.stringify({ v: 1, action: 'correct', correction: 'ok', sessionId: 'chat-a' }),
    JSON.stringify({ v: 1, action: 'correct', correction: 'ok', summary: '模型推测' }),
  ]
  store.calls.length = 0
  for (const raw of corrupt) {
    store.data.set(key, raw)
    await assert.rejects(vault.load(target, observation), {
      message: 'Invalid stored review decision',
    })
    assert.equal(store.data.get(key), raw)
  }
  assert.deepEqual(
    store.calls,
    corrupt.map(() => `get:${key}`)
  )
  store.data.set(key, original)
  assert.deepEqual(await vault.load(target, observation), {
    action: 'correct',
    correction: '明确的更正',
  })

  const otherTarget: ReviewVaultTarget = { ...target, otherId: 3 }
  const otherObservation = observationFor(otherTarget)
  await vault.save(otherTarget, decisionFor(otherTarget, 'reject', undefined, otherObservation))
  store.data.set(key, '{')
  assert.deepEqual(await vault.load(otherTarget, otherObservation), { action: 'reject' })
  await vault.delete(target, observation)
  assert.equal(store.data.has(key), false)
})

test('recovers a saved rejection after a temporary storage failure without rewriting it', async () => {
  const store = memoryStorage()
  const observation = observationFor(target)
  await createReviewVault(store.storage).save(target, decisionFor(target, 'reject'))
  let unavailable = true
  const vault = createReviewVault({
    ...store.storage,
    getItem(key) {
      if (unavailable) throw new Error('Storage unavailable')
      return store.storage.getItem(key)
    },
  })
  store.calls.length = 0
  await assert.rejects(vault.load(target, observation), /Storage unavailable/)
  unavailable = false
  assert.deepEqual(await vault.load(target, observation), { action: 'reject' })
  assert.deepEqual(store.calls, [`get:${[...store.data.keys()][0]}`])
})

test('captures the target and decision at call time instead of using mutated objects', async () => {
  const store = memoryStorage()
  const vault = createReviewVault(store.storage)
  const mutableTarget: ReviewVaultTarget = { sessionId: 'chat-a', meId: 1, otherId: 2 }
  const decision = decisionFor(mutableTarget, 'correct', '旧更正')
  const originalObservation = observationFor(mutableTarget)
  const pending = vault.save(mutableTarget, decision)
  mutableTarget.sessionId = 'chat-b'
  mutableTarget.meId = 7
  mutableTarget.otherId = 8
  decision.correction = '被修改的文本'
  decision.observation.citations[0].quote = '改过的原话'
  await pending

  assert.deepEqual(await vault.load(target, originalObservation), { action: 'correct', correction: '旧更正' })
  assert.equal(await vault.load(target, decision.observation), null)
  assert.equal(await vault.load(mutableTarget, observationFor(mutableTarget)), null)
})

test('an older pending save cannot recreate a record deleted after it', async () => {
  const store = memoryStorage()
  const vault = createReviewVault(store.storage)
  const observation = observationFor(target)
  const subtle = globalThis.crypto.subtle
  const originalDigest = subtle.digest
  let release = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let calls = 0
  subtle.digest = async (algorithm, data) => {
    calls += 1
    const result = originalDigest.call(subtle, algorithm, data)
    if (calls === 1) await gate
    return result
  }
  try {
    const saving = vault.save(target, decisionFor(target, 'correct', '不应复活'))
    const deleting = vault.delete(target, observation)
    await new Promise((resolve) => setTimeout(resolve, 5))
    release()
    await Promise.all([saving, deleting])
    assert.equal(await vault.load(target, observation), null)
    assert.equal(store.data.size, 0)
  } finally {
    subtle.digest = originalDigest
  }
})

test('withdrawal before a pending save commits preserves the previous local correction', async () => {
  const store = memoryStorage()
  const vault = createReviewVault(store.storage)
  const observation = observationFor(target)
  await vault.save(target, decisionFor(target, 'correct', '先确认清单'))

  let current = true
  const pending = vault.save(target, decisionFor(target, 'reject'), () => current)
  current = false
  await pending
  assert.deepEqual(await vault.load(target, observation), { action: 'correct', correction: '先确认清单' })

  await vault.save(target, decisionFor(target, 'reject'), () => true)
  assert.deepEqual(await vault.load(target, observation), { action: 'reject' })
})

test('withdrawal stops queued local reads without changing saved corrections', async () => {
  const store = memoryStorage()
  const observation = observationFor(target)
  const originals = new Map<number, string>()
  for (const citation of observation.citations) originals.set(citation.messageId, citation.quote)
  const full = { ...target, originals }
  const vault = createReviewVault(store.storage)
  await vault.save(target, decisionFor(target, 'correct', '旧记录'))
  await vault.save(full, decisionFor(target, 'correct', '原文记录'))
  const entries = [...store.data]
  assert.equal(entries.length, 2)

  for (const stage of ['before', 'between', 'after', 'active']) {
    let current = true
    let reads = 0
    const reader = createReviewVault({
      ...store.storage,
      getItem(key: string) {
        const value = store.storage.getItem(key)
        reads++
        if ((stage === 'between' && reads === 1) || (stage === 'after' && reads === 2)) current = false
        return value
      },
    })
    const pending = loadStoredReviews(reader, full, observation, () => current)
    if (stage === 'before') current = false
    const result = await pending
    assert.equal(reads, stage === 'before' ? 0 : stage === 'between' ? 1 : 2, stage)
    if (stage === 'active') {
      assert.deepEqual(result.decision, { action: 'correct', correction: '原文记录' })
      assert.deepEqual(result.legacyDecision, { action: 'correct', correction: '旧记录' })
    } else {
      assert.deepEqual(result, { decision: null, legacyDecision: null }, stage)
    }
    assert.deepEqual([...store.data], entries)
  }
})
