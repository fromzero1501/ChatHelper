// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { checkDraft, createReplySession, makeDraftRequest, type DraftRequest } from './reply'

const input = { mode: 'auto', incoming: '还能少吗？', goal: '砍价', limits: '最高5400元；不说急着搬家' } as const

describe('private draft request boundaries', () => {
  it('sends only public goal and incoming text, never the private field', () => {
    const r = makeDraftRequest(input, new AbortController().signal)
    expect(JSON.parse(r.user)).toEqual({ expert: 'negotiation', goal: input.goal, incoming: input.incoming })
    expect(r.system + r.user).not.toContain('5400')
    expect(r.system + r.user).not.toContain('搬家')
  })
  it('blocks a private amount even with full width digits and punctuation', () => {
    expect(() => checkDraft('我出５，４００元', input.limits)).toThrow('私密')
    expect(checkDraft('  能再优惠一点吗？ ', input.limits)).toBe('能再优惠一点吗？')
    expect(() => checkDraft('   ')).toThrow('没有收到')
  })
  it('rejects late replies even if a provider ignores cancellation', async () => {
    const pending: Array<{ r: DraftRequest; done: (value: string) => void }> = []
    const session = createReplySession((r) => new Promise<string>((done) => pending.push({ r, done })))
    const first = session.generate(input)
    const second = session.generate(input)
    expect(pending[0].r.signal.aborted).toBe(true)
    pending[0].done('旧消息')
    await expect(first).rejects.toThrow('取消')
    pending[1].done('新的建议')
    await expect(second).resolves.toBe('新的建议')
  })
  it('does not surface provider errors containing conversation material', async () => {
    const session = createReplySession(async () => {
      throw new Error(input.incoming)
    })
    await expect(session.generate(input)).rejects.toThrow('检查模型')
  })
})
