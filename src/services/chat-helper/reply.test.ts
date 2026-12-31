// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import test from 'node:test'
import { checkDraft, createReplySession, makeDraftRequest, type DraftRequest } from './reply.ts'

const input = { mode: 'auto', incoming: '还能少吗？', goal: '砍价', limits: '最高5400元；不说急着搬家' } as const

test('private draft request boundaries sends only public goal and incoming text, never the private field', () => {
  const r = makeDraftRequest(input, new AbortController().signal)
  assert.deepEqual(JSON.parse(r.user), { expert: 'negotiation', goal: input.goal, incoming: input.incoming })
  assert.equal((r.system + r.user).includes('5400'), false)
  assert.equal((r.system + r.user).includes('搬家'), false)
})

test('private draft request boundaries blocks a private amount even with full width digits and punctuation', () => {
  assert.throws(() => checkDraft('我出５，４００元', input.limits), /私密/)
  assert.equal(checkDraft('  能再优惠一点吗？ ', input.limits), '能再优惠一点吗？')
  assert.throws(() => checkDraft('   '), /没有收到/)
})

test('private draft request boundaries rejects late replies even if a provider ignores cancellation', async () => {
  const pending: Array<{ r: DraftRequest; done: (value: string) => void }> = []
  const session = createReplySession((r) => new Promise<string>((done) => pending.push({ r, done })))
  const first = session.generate(input)
  const second = session.generate(input)
  assert.equal(pending[0].r.signal.aborted, true)
  pending[0].done('旧消息')
  await assert.rejects(first, /取消/)
  pending[1].done('新的建议')
  assert.equal(await second, '新的建议')
})

test('private draft request boundaries does not surface provider errors containing conversation material', async () => {
  const session = createReplySession(async () => {
    throw new Error(input.incoming)
  })
  await assert.rejects(session.generate(input), /检查模型/)
})
