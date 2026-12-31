// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import test from 'node:test'
import type { AnalysisSession } from '@/types/base'
import type { MemberWithStats } from '@/types/analysis'
import type { MessageAdapter, MessageRecord } from '../message/types.ts'
import { loadSessionHistoryPreview, type HistoryIdentitySide, type HistoryPreviewServices } from './history-source.ts'

import { draftWithHistory, observeSelected, sharingSummary } from './context-draft.ts'
import { makeLocalPreview } from './preview.ts'
import { confirmSelection, refreshSelection } from './selection-context.ts'

const SESSION_ID = 'session-a'

function session(overrides: Partial<AnalysisSession> = {}): AnalysisSession {
  return {
    id: SESSION_ID,
    name: '测试会话',
    platform: 'wechat' as AnalysisSession['platform'],
    type: 'private' as AnalysisSession['type'],
    importedAt: 1,
    messageCount: 2,
    memberCount: 2,
    dbPath: '',
    groupId: null,
    groupAvatar: null,
    ownerId: 'owner-p',
    ownerName: '我',
    ownerStatus: 'resolved',
    ownerExcluded: false,
    memberAvatar: null,
    lastMessageTs: 2,
    summaryCount: 0,
    aiConversationCount: 0,
    ...overrides,
  }
}

function member(id: number, platformId: string, name: string, messageCount = 2): MemberWithStats {
  return {
    id,
    platformId,
    accountName: name,
    groupNickname: null,
    aliases: [],
    messageCount,
    lastMessageTs: 100,
    avatar: null,
  }
}

function message(
  id: number,
  senderId: number,
  senderPlatformId: string,
  senderName: string,
  timestamp: number,
  content: string
): MessageRecord {
  return {
    id,
    senderId,
    senderName,
    senderPlatformId,
    senderAliases: [],
    senderAvatar: null,
    content,
    timestamp,
    type: 0,
    replyToMessageId: null,
    replyToContent: null,
    replyToSenderName: null,
  }
}

function stubServices(options: {
  session: AnalysisSession | null
  members?: MemberWithStats[]
  recent?: MessageRecord[]
  search?: MessageRecord[]
  failMessageReads?: boolean
}) {
  const calls = {
    getSession: [] as string[],
    getMembers: [] as string[],
    recent: [] as unknown[][],
    search: [] as unknown[][],
  }
  const guardMessageReads = () => {
    if (options.failMessageReads) throw new Error('message read must not run before identity is ready')
  }
  const services: HistoryPreviewServices = {
    data: {
      async getSession(sessionId: string) {
        calls.getSession.push(sessionId)
        return options.session
      },
      async getMembers(sessionId: string) {
        calls.getMembers.push(sessionId)
        return options.members ?? []
      },
    },
    messages: {
      async getAllRecentMessages(...args: Parameters<MessageAdapter['getAllRecentMessages']>) {
        guardMessageReads()
        calls.recent.push(args)
        const messages = options.recent ?? []
        return { messages, total: messages.length }
      },
      async searchMessages(...args: Parameters<MessageAdapter['searchMessages']>) {
        guardMessageReads()
        calls.search.push(args)
        const messages = options.search ?? []
        return { messages, total: messages.length }
      },
    },
  }
  return { services, calls }
}

test('stops a superseded preview before further reads or returning stale messages', async () => {
  for (const stopAfter of ['session', 'members', 'recent', 'search'] as const) {
    const { services, calls } = stubServices({
      session: session(),
      members: [member(1, 'owner-p', '我'), member(2, 'other-p', '对方')],
      recent: [message(1, 1, 'owner-p', '我', 1, '核对清单')],
    })
    const reads = { session: calls.getSession, members: calls.getMembers, recent: calls.recent, search: calls.search }
    await assert.rejects(
      loadSessionHistoryPreview(
        { sessionId: SESSION_ID, keywords: ['核对'] },
        services,
        () => reads[stopAfter].length === 0
      ),
      /Preview changed/
    )
    assert.equal(calls.getSession.length, 1)
    assert.equal(calls.getMembers.length, stopAfter === 'session' ? 0 : 1)
    assert.equal(calls.recent.length, stopAfter === 'recent' || stopAfter === 'search' ? 1 : 0)
    assert.equal(calls.search.length, stopAfter === 'search' ? 1 : 0)
  }
})

test('linked replies stay available for drafting but not for style or profile evidence', async () => {
  const members = [member(1, 'owner-p', '我'), member(2, 'other-p', '对方')]
  const own = Array.from({ length: 5 }, (_, i) => message(i + 1, 1, 'owner-p', '我', i, `说明${i}`))
  const peer = message(6, 2, 'other-p', '对方', 6, '下周确认')
  const linked = { replyToMessageId: 'old-id', replyToContent: '旧引文', replyToSenderName: '原作者' }
  async function load(recent: MessageRecord[]) {
    const { services } = stubServices({ session: session(), members, recent })
    const preview = await loadSessionHistoryPreview({ sessionId: SESSION_ID }, services)
    assert.equal(preview.status, 'ready')
    return preview
  }
  const recent = [
    ...own.slice(0, 4),
    { ...own[4], ...linked },
    { ...peer, replyToMessageId: 'unresolved' },
    message(7, 2, 'other-p', '对方', 7, '先看清单'),
    message(8, 2, 'other-p', '对方', 8, '再核对配件'),
  ]
  const preview = await load(recent)
  const context = confirmSelection(preview, [5, 6, 7, 8], true)
  const local = makeLocalPreview(context.input)
  assert.equal(local.style.status, 'insufficient')
  assert.equal(local.style.sampleCount, 4)
  assert.equal(sharingSummary(local.messages).analysis.count, 2)
  const signal = new AbortController().signal
  const draft = draftWithHistory({ mode: 'auto', incoming: '行吗', goal: '' }, signal, context)
  assert.deepEqual(JSON.parse(draft.user).history.slice(0, 2), [
    { role: 'me', content: '说明4' },
    { role: 'other', content: '下周确认' },
  ])
  assert.doesNotMatch(draft.user, /old-id|旧引文|原作者|unresolved/)
  let sent: unknown
  await observeSelected(
    context,
    async ({ user }) => {
      sent = JSON.parse(user).messages
      return JSON.stringify({ observations: [] })
    },
    signal
  )
  assert.deepEqual(sent, [
    { messageId: 1, content: '先看清单' },
    { messageId: 2, content: '再核对配件' },
  ])
  const changed = await load([...own, peer, ...recent.slice(6)])
  assert.throws(() => refreshSelection(confirmSelection(preview, [7], true), changed))
  assert.throws(() => refreshSelection(confirmSelection(preview, [6], false), changed))
})

test('drops a disputed message before participant and content filtering in either read order', async () => {
  const members = [member(1, 'owner-p', '我'), member(2, 'other-p', '对方')]
  const disputed = message(7, 2, 'other-p', '对方', 10, '确认地址')
  const stable = message(8, 1, 'owner-p', '我', 20, '确认清单')
  const conflicts = [
    { ...disputed, senderPlatformId: 'third-p' },
    { ...disputed, senderPlatformId: '' },
    { ...disputed, content: '   ' },
    { ...disputed, content: '确认时间' },
    { ...disputed, replyToMessageId: 'source' },
  ]
  for (const conflict of conflicts) {
    for (const [left, right] of [
      [disputed, conflict],
      [conflict, disputed],
    ]) {
      const { services } = stubServices({
        session: session(),
        members,
        recent: [left, stable],
        search: [right, { ...stable }, disputed],
      })
      const result = await loadSessionHistoryPreview({ sessionId: SESSION_ID, keywords: ['确认'] }, services)
      assert.equal(result.status, 'ready')
      if (result.status !== 'ready') return
      assert.deepEqual(
        result.selection.messages.map((row) => [row.messageId, row.matches]),
        [[8, ['recent', 'related']]]
      )
    }
  }
})

test('fills sparse windows without letting keyword hits replace recent participant text', async () => {
  const { services } = stubServices({
    session: session(),
    members: [member(1, 'owner-p', '我'), member(2, 'other-p', '对方')],
  })
  const mine = message(10, 1, 'owner-p', '我', 10, '已收到')
  const theirs = message(9, 2, 'other-p', '对方', 9, '核对明细')
  const media = Array.from({ length: 8 }, (_, i) => ({
    ...message(i + 11, 2, 'other-p', '对方', 11 + i, '图片'),
    type: 1,
  }))
  const recent = [theirs, mine, ...media]
  const noise = Array.from({ length: 8 }, (_, i) => message(30 - i, 3, 'third-p', '旁人', 30 - i, '核对清单'))
  const related = [...noise, theirs, message(1, 2, 'other-p', '对方', 1, '核对数量')]
  services.messages.getAllRecentMessages = async (_id, _filter, limit = 100) => ({
    messages: recent.slice(-limit),
    total: recent.length,
  })
  services.messages.searchMessages = async (_id, _keywords, _filter, limit = 100, offset = 0) => ({
    messages: related.slice(offset, offset + limit),
    total: related.length,
  })
  const result = await loadSessionHistoryPreview(
    { sessionId: SESSION_ID, keywords: ['核对'], recentLimit: 2, relatedLimit: 2 },
    services
  )
  assert.equal(result.status, 'ready')
  if (result.status !== 'ready') return
  assert.deepEqual(
    result.selection.recent.map((row) => row.messageId),
    [9, 10]
  )
  assert.deepEqual(
    result.selection.related.map((row) => row.messageId),
    [1, 9]
  )
  assert.deepEqual(
    result.selection.messages.map((row) => row.messageId),
    [1, 9, 10]
  )
})

test('bounds sparse reads and never revives recalled or missing text on a wider read', async () => {
  const { services } = stubServices({
    session: session(),
    members: [member(1, 'owner-p', '我'), member(2, 'other-p', '对方')],
  })
  const original = message(20, 2, 'other-p', '对方', 20, '核对时间')
  const limits: number[] = []
  services.messages.getAllRecentMessages = async (_id, _filter, limit = 100) => {
    limits.push(limit)
    assert.ok(limits.length <= 2 && limit <= 320)
    const messages = Array.from({ length: limit - 2 }, (_, i) => ({ ...original, id: i + 100, type: 1 }))
    messages.push({ ...original, type: limits.length === 1 ? 81 : 0 })
    messages.push({ ...original, id: 21, type: limits.length === 1 ? 0 : 1 })
    return { messages, total: 10000 }
  }
  const old = message(1, 2, 'other-p', '对方', 1, '核对数量')
  services.messages.searchMessages = async () => ({ messages: [old], total: 1 })
  const result = await loadSessionHistoryPreview({ sessionId: SESSION_ID, keywords: ['核对'] }, services)
  assert.equal(result.status, 'ready')
  if (result.status !== 'ready') return
  assert.deepEqual(result.selection.recent, [])
  assert.deepEqual(
    result.selection.messages.map((row) => row.messageId),
    [1]
  )
  assert.equal(limits.length, 2)
})

test('rejects a stale refill before any further keyword reads', async () => {
  const { services, calls } = stubServices({
    session: session(),
    members: [member(1, 'owner-p', '我'), member(2, 'other-p', '对方')],
  })
  let reads = 0
  services.messages.getAllRecentMessages = async (_id, _filter, limit = 100) => {
    reads++
    const row = message(1, 1, 'owner-p', '我', 1, '图片')
    const messages = Array.from({ length: limit }, (_, id) => ({ ...row, id: id + 1, type: 1 }))
    return { messages, total: 100 }
  }
  await assert.rejects(
    loadSessionHistoryPreview({ sessionId: SESSION_ID, keywords: ['核对'], recentLimit: 1 }, services, () => reads < 2),
    /Preview changed/
  )
  assert.equal(reads, 2)
  assert.equal(calls.search.length, 0)
})

test('distinguishes a capped preview from an exhausted search without reading more history', async () => {
  for (const window of ['recent', 'related'] as const) {
    for (const total of [16, 17]) {
      const { services } = stubServices({
        session: session(),
        members: [member(1, 'owner-p', '我'), member(2, 'other-p', '对方')],
      })
      const sizes: number[] = []
      const page = (limit = 100) => {
        sizes.push(limit)
        const messages = Array.from({ length: Math.min(total, limit) }, (_, i) =>
          message(i + 1, 3, 'third-p', '旁人', i + 1, '确认数量')
        )
        return { messages, total }
      }
      services.messages.getAllRecentMessages = async (_id, _filter, limit) => page(limit)
      services.messages.searchMessages = async (_id, _keywords, _filter, limit) => page(limit)
      const result = await loadSessionHistoryPreview(
        {
          sessionId: SESSION_ID,
          recentLimit: window === 'recent' ? 1 : 0,
          relatedLimit: window === 'related' ? 1 : 0,
          keywords: ['确认'],
        },
        services
      )
      assert.equal(result.status, 'ready')
      if (result.status !== 'ready') return
      assert.deepEqual(result.selection.messages, [])
      assert.equal(Boolean(result.limited), total > 16)
      assert.deepEqual(sizes, [4, 16])
    }
  }
})

test('orders same-second local hits like recent messages before applying the related limit', async () => {
  const members = [member(1, 'owner-p', '我'), member(2, 'other-p', '对方')]
  const earlier = message(40, 1, 'owner-p', '我', 99, '确认数量')
  const first = message(11, 2, 'other-p', '对方', 100, '确认时间')
  const second = message(12, 1, 'owner-p', '我', 100, '确认名单')
  const last = message(13, 2, 'other-p', '对方', 100, '确认地址')
  for (const search of [
    [last, second, first, earlier],
    [first, last, second, earlier],
  ]) {
    const { services } = stubServices({ session: session(), members, recent: [last], search })
    const result = await loadSessionHistoryPreview(
      { sessionId: SESSION_ID, keywords: ['确认'], recentLimit: 1, relatedLimit: 2 },
      services
    )
    assert.equal(result.status, 'ready')
    if (result.status !== 'ready') return
    assert.deepEqual(
      result.selection.recent.map((row) => row.messageId),
      [13]
    )
    assert.deepEqual(
      result.selection.related.map((row) => row.messageId),
      [12, 13]
    )
    assert.deepEqual(
      result.selection.messages.map((row) => row.messageId),
      [12, 13]
    )
  }
})

test('only participant text survives recent and search, including conflicting recall records', async () => {
  const members = [member(1, 'owner-p', '阿明'), member(2, 'other-p', '阿明')]
  const mine = message(1, 1, 'owner-p', '阿明', 10, '确认时间')
  const theirs = message(2, 2, 'other-p', '阿明', 20, '确认地址')
  const recalled = message(3, 2, 'other-p', '阿明', 30, '确认订单')
  const excluded = [1, 5, 25, 80, 81, 99, 101].map((type, i) => ({
    ...(i % 2 ? mine : theirs),
    id: 10 + i,
    type,
  }))
  const { services } = stubServices({
    session: session(),
    members,
    recent: [mine, recalled, ...excluded.slice(0, 4)],
    search: [theirs, { ...recalled, type: 81 }, ...excluded.slice(4)],
  })

  const result = await loadSessionHistoryPreview({ sessionId: SESSION_ID, keywords: ['确认'] }, services)
  assert.equal(result.status, 'ready')
  if (result.status !== 'ready') return
  assert.deepEqual(
    result.selection.messages.map((row) => [row.messageId, row.role]),
    [
      [1, 'me'],
      [2, 'other'],
    ]
  )
})

test('loads a private chat preview through the real service contract and reuses history selection', async () => {
  const members = [member(1, 'owner-p', '阿明'), member(2, 'other-p', '阿明')]
  const overlap = message(12, 1, 'owner-p', '阿明', 300, '可以按流程退款')
  const recent = [
    message(7, 2, '   ', '阿明', 80, '缺少平台标识'),
    message(11, 2, 'other-p', '阿明', 200, '想退钱'),
    overlap,
  ]
  const oldRelated = message(9, 2, 'other-p', '阿明', 50, '之前也退款过')
  const { services, calls } = stubServices({
    session: session(),
    members,
    recent,
    search: [overlap, oldRelated],
  })

  const result = await loadSessionHistoryPreview(
    { sessionId: SESSION_ID, keywords: [' 退款 '], recentLimit: 2, relatedLimit: 2 },
    services
  )

  assert.equal(result.status, 'ready')
  if (result.status !== 'ready') return
  assert.equal(result.meId, 'owner-p')
  assert.equal(result.otherId, 'other-p')
  assert.deepEqual(
    result.selection.recent.map((row) => row.messageId),
    [11, 12]
  )
  assert.deepEqual(
    result.selection.related.map((row) => row.messageId),
    [9, 12]
  )
  assert.deepEqual(
    result.selection.messages.map((row) => [row.messageId, row.role, row.content]),
    [
      [9, 'other', '之前也退款过'],
      [11, 'other', '想退钱'],
      [12, 'me', '可以按流程退款'],
    ]
  )
  assert.deepEqual(result.selection.messages.find((row) => row.messageId === 12)?.matches, ['recent', 'related'])
  assert.ok(!result.selection.messages.some((row) => row.messageId === 7))

  assert.deepEqual(calls.getSession, [SESSION_ID])
  assert.deepEqual(calls.getMembers, [SESSION_ID])
  assert.equal(calls.recent.length, 1)
  assert.equal(calls.recent[0][0], SESSION_ID)
  assert.ok(Number(calls.recent[0][2]) >= 2)
  assert.equal(calls.search.length, 1)
  assert.equal(calls.search[0][0], SESSION_ID)
  assert.deepEqual(calls.search[0][1], ['退款'])
  assert.ok(Number(calls.search[0][3]) >= 2)
})

test('requires an explicit counterpart in group chats and accepts the stable choice from candidates', async () => {
  const members = [member(1, 'owner-p', '同名'), member(2, 'other-a', '同名'), member(3, 'other-b', '同名')]
  const group = session({ type: 'group' as AnalysisSession['type'], memberCount: 3 })

  const first = stubServices({ session: group, members, failMessageReads: true })
  const pending = await loadSessionHistoryPreview({ sessionId: SESSION_ID }, first.services)
  assert.deepEqual(pending, {
    status: 'needs_selection',
    sessionId: SESSION_ID,
    missing: ['other'],
    candidates: [
      { id: 'owner-p', memberId: 1, name: '同名', messageCount: 2 },
      { id: 'other-a', memberId: 2, name: '同名', messageCount: 2 },
      { id: 'other-b', memberId: 3, name: '同名', messageCount: 2 },
    ],
  })
  assert.equal(first.calls.recent.length, 0)
  assert.equal(first.calls.search.length, 0)

  const second = stubServices({
    session: group,
    members,
    recent: [
      message(1, 1, 'owner-p', '同名', 100, '我的消息'),
      message(2, 2, 'other-a', '同名', 101, '甲的消息'),
      message(3, 3, 'other-b', '同名', 102, '乙的消息'),
    ],
  })
  const ready = await loadSessionHistoryPreview(
    { sessionId: SESSION_ID, otherId: 'other-b', recentLimit: 10 },
    second.services
  )
  assert.equal(ready.status, 'ready')
  if (ready.status !== 'ready') return
  assert.equal(ready.meId, 'owner-p')
  assert.equal(ready.otherId, 'other-b')
  assert.deepEqual(
    ready.selection.messages.map((row) => [row.messageId, row.role]),
    [
      [1, 'me'],
      [3, 'other'],
    ]
  )
})

test('leaves identity unresolved when session metadata cannot prove it', async () => {
  const twoMembers = [member(1, 'owner-p', '我'), member(2, 'other-p', '对方')]
  const threeMembers = [...twoMembers, member(3, 'other-b', '乙')]
  const cases: Array<{
    name: string
    session: AnalysisSession
    members: MemberWithStats[]
    missing: HistoryIdentitySide[]
  }> = [
    {
      name: 'missing owner',
      session: session({ ownerId: null, ownerStatus: 'missing' }),
      members: twoMembers,
      missing: ['me', 'other'],
    },
    {
      name: 'excluded owner',
      session: session({ ownerExcluded: true }),
      members: twoMembers,
      missing: ['me', 'other'],
    },
    {
      name: 'private chat with several other members',
      session: session(),
      members: threeMembers,
      missing: ['other'],
    },
    {
      name: 'duplicate platform id for the owner',
      session: session(),
      members: [member(1, 'owner-p', '我'), member(2, 'owner-p', '同名副本'), member(3, 'other-p', '对方')],
      missing: ['me', 'other'],
    },
  ]

  for (const item of cases) {
    const { services, calls } = stubServices({
      session: item.session,
      members: item.members,
      failMessageReads: true,
    })
    const result = await loadSessionHistoryPreview({ sessionId: SESSION_ID }, services)
    assert.equal(result.status, 'needs_selection', item.name)
    if (result.status !== 'needs_selection') continue
    assert.deepEqual(result.missing, item.missing, item.name)
    assert.ok(result.candidates.length > 0, item.name)
    assert.equal(calls.recent.length, 0, item.name)
    assert.equal(calls.search.length, 0, item.name)
  }
})

test('rejects an unknown explicit identity and refuses identical me/other ids', async () => {
  const members = [member(1, 'owner-p', '我'), member(2, 'other-p', '对方')]
  const { services, calls } = stubServices({ session: session(), members, failMessageReads: true })

  const unknown = await loadSessionHistoryPreview(
    { sessionId: SESSION_ID, meId: 'owner-p', otherId: 'ghost' },
    services
  )
  assert.equal(unknown.status, 'needs_selection')
  if (unknown.status === 'needs_selection') {
    assert.deepEqual(unknown.missing, ['other'])
    assert.deepEqual(
      unknown.candidates.map((choice) => choice.id),
      ['owner-p', 'other-p']
    )
  }
  assert.equal(calls.recent.length, 0)

  await assert.rejects(
    () => loadSessionHistoryPreview({ sessionId: SESSION_ID, meId: 'owner-p', otherId: ' owner-p ' }, services),
    /must differ/
  )
  await assert.rejects(() => loadSessionHistoryPreview({ sessionId: '   ' }, services), /sessionId is required/)
})

test('returns session_not_found without reading members or messages', async () => {
  const { services, calls } = stubServices({ session: null, failMessageReads: true })
  const result = await loadSessionHistoryPreview({ sessionId: SESSION_ID }, services)
  assert.deepEqual(result, { status: 'session_not_found', sessionId: SESSION_ID })
  assert.deepEqual(calls.getSession, [SESSION_ID])
  assert.deepEqual(calls.getMembers, [])
  assert.equal(calls.recent.length, 0)
  assert.equal(calls.search.length, 0)
})

test('skips message reads when no window or keyword is requested', async () => {
  const members = [member(1, 'owner-p', '我'), member(2, 'other-p', '对方')]

  const blank = stubServices({ session: session(), members, failMessageReads: true })
  const none = await loadSessionHistoryPreview(
    { sessionId: SESSION_ID, keywords: ['   '], recentLimit: 0, relatedLimit: 5 },
    blank.services
  )
  assert.equal(none.status, 'ready')
  if (none.status === 'ready') assert.deepEqual(none.selection.messages, [])
  assert.equal(blank.calls.recent.length, 0)
  assert.equal(blank.calls.search.length, 0)

  const recentCall = stubServices({
    session: session(),
    members,
    recent: [message(1, 2, 'other-p', '对方', 10, '最近')],
  })
  const onlyRecent = await loadSessionHistoryPreview(
    { sessionId: SESSION_ID, keywords: ['退款'], recentLimit: 5, relatedLimit: 0 },
    recentCall.services
  )
  assert.equal(onlyRecent.status, 'ready')
  assert.equal(recentCall.calls.recent.length, 1)
  assert.equal(recentCall.calls.search.length, 0)
})
