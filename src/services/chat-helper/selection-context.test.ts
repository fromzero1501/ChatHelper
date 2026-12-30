// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import test from 'node:test'
import { canCopySelection, confirmSelection, refreshSelection, type ReadyPreview } from './selection-context.ts'
import { selectHistory } from './history.ts'
import { draftWithHistory } from './context-draft.ts'
import { appendPastedTranscript, parsePastedConversation } from './pasted-conversation.ts'
import { transcribeLines } from './screenshot.ts'

const scope = { sessionId: 'local-a', meId: 'owner', otherId: 'buyer' }
function create(content = '想确认一下价格'): ReadyPreview {
  const selection = selectHistory({ ...scope, messages: [
    { sessionId: scope.sessionId, senderId: 'buyer', messageId: 11, speaker: '同名', timestamp: 4, content },
    { sessionId: scope.sessionId, senderId: 'owner', messageId: 12, speaker: '同名', timestamp: 5, content: '不选' },
  ] })
  return { status: 'ready', ...scope, selection }
}

test('mixed transcript drops expired approvals at the preview boundary', () => {
  const sessionId = 'pasted:window'
  const preview = (text: string): ReadyPreview => {
    const input = parsePastedConversation(text, sessionId)
    const selection = selectHistory({ ...input, recentLimit: 100 })
    return { status: 'ready', sessionId, meId: 'self', otherId: 'peer', selection }
  }
  const pasted = Array.from({ length: 100 }, (_, i) => `对方：合成消息${i + 1}`).join('\n')
  const previous = confirmSelection(preview(pasted), [1, 100], false)
  const transcript = transcribeLines([
    { side: '我', text: '我来核实' },
    { side: '对方', text: '未勾选的追问' },
  ])
  const latest = preview(appendPastedTranscript(pasted, transcript))
  assert.equal(latest.selection.messages.length, 100)
  assert.throws(() => refreshSelection(previous, latest))

  const current = confirmSelection(latest, [101, 100], true)
  assert.equal(current.useStyle, false)
  const request = draftWithHistory(
    { incoming: '请确认', goal: '', mode: 'auto' },
    new AbortController().signal,
    refreshSelection(current, latest)
  )
  assert.deepEqual(JSON.parse(request.user).history, [
    { role: 'other', content: '合成消息100' },
    { role: 'me', content: '我来核实' },
  ])
})

test('omits unapproved messages and rejects stale or repeated identifiers', () => {
  const preview = create()
  assert.throws(() => confirmSelection(preview, [11, 11], false))
  assert.throws(() => confirmSelection(preview, [33], false))
  const approved = confirmSelection(preview, [11], false)
  assert.throws(() => refreshSelection(approved, create('被更正的发言')))
  assert.throws(() => refreshSelection(approved, { ...preview, otherId: 'other' }))
  const request = draftWithHistory({ incoming: '能少吗', goal: '', mode: 'auto' }, new AbortController().signal,
    refreshSelection(approved, create()))
  assert.deepEqual(JSON.parse(request.user).history, [{ role: 'other', content: '想确认一下价格' }])
  assert.doesNotMatch(request.user, /不选|同名|local-a|buyer|owner/)
})

test('a late change to unselected personal messages cannot silently change approved style', () => {
  const target = { sessionId: 'style-isolation', meId: 'myself', otherId: 'contact' }
  const previewFor = (last: string): ReadyPreview => {
    const messages = ['对方的原话', '第一条', '第二条', '第三条', '第四条', last].map((content, index) => ({
      sessionId: target.sessionId,
      senderId: index ? target.meId : target.otherId,
      speaker: index ? '本人' : '对方',
      timestamp: index + 1,
      messageId: index + 1,
      content,
    }))
    return { status: 'ready', ...target, selection: selectHistory({ ...target, messages }) }
  }
  const shown = previewFor('第五条')
  const changed = previewFor('这是一条后续同步进来的新发言，未出现在授权预览中。')
  const withStyle = confirmSelection(shown, [1], true)
  assert.throws(() => refreshSelection(withStyle, changed))
  const quotesOnly = confirmSelection(shown, [1], false)
  const request = draftWithHistory(
    { incoming: '好么', goal: '', mode: 'auto' },
    new AbortController().signal,
    refreshSelection(quotesOnly, changed)
  )
  assert.deepEqual(JSON.parse(request.user).history, [{ role: 'other', content: '对方的原话' }])
  assert.doesNotMatch(request.user + request.system, /后续同步|第五条/)
  assert.doesNotThrow(() => refreshSelection(withStyle, shown))
})

test('style checks ignore unselected quotes but still protect sent samples and selected text', async () => {
  function preview(last: string, manualEntry = false): ReadyPreview {
    const messages = ['一', '二', '三', '四', '五', last].map((content, i) => ({
      sessionId: scope.sessionId,
      senderId: scope.meId,
      speaker: '本人',
      messageId: i + 1,
      timestamp: i + 1,
      content,
    }))
    const selection = selectHistory({ ...scope, messages, ...(manualEntry ? { manualEntry: true as const } : {}) })
    return { status: 'ready', ...scope, selection }
  }
  const original = preview('> 旧引用\n本人回复')
  const edited = preview('> 新引用\n本人回复')
  const sent = preview('本人新发言')
  const style = confirmSelection(original, [], true)
  const copyWith = (next: ReadyPreview) =>
    canCopySelection(style, async () => confirmSelection(next, [], true), () => true)
  assert.equal(refreshSelection(style, edited), style)
  assert.equal(await copyWith(edited), true)
  assert.throws(() => refreshSelection(confirmSelection(original, [6], true), edited))
  assert.throws(() => refreshSelection(style, sent))
  assert.equal(await copyWith(sent), false)
  const manual = preview('> 旧引用\n本人回复', true)
  assert.throws(() => refreshSelection(style, manual))
  assert.equal(await copyWith(manual), false)
})

test('a new message cannot expand or invalidate a frozen style snapshot', async () => {
  function preview(ids: number[]): ReadyPreview {
    const messages = ids.map((id) => ({
      sessionId: scope.sessionId,
      messageId: id,
      senderId: scope.meId,
      speaker: '本人',
      timestamp: id,
      content: id === 6 ? '新增未授权样本' : `合成发言${id}`,
    }))
    return { status: 'ready', ...scope, selection: selectHistory({ ...scope, messages }) }
  }
  const approved = confirmSelection(preview([1, 2, 3, 4, 5]), [], true)
  const latest = preview([1, 2, 3, 4, 5, 6])
  const refreshed = refreshSelection(approved, latest)
  assert.equal(refreshed, approved)
  assert.deepEqual(refreshed.input.messages.map((row) => row.messageId), [1, 2, 3, 4, 5])
  assert.equal(await canCopySelection(approved, async () => refreshed, () => true), true)
  const expanded = confirmSelection(latest, [], true)
  assert.equal(await canCopySelection(approved, async () => expanded, () => true), false)
  assert.throws(() => refreshSelection(approved, preview([2, 3, 4, 5, 6])))
  const edited = preview([1, 2, 3, 4, 5, 6])
  const changed = edited.selection.messages.map((row) => row.messageId === 2 ? { ...row, content: '已修改' } : row)
  assert.throws(() => refreshSelection(approved, {
    ...edited,
    selection: { ...edited.selection, messages: changed, recent: changed },
  }))
})

test('copy rejects edited or missing sources and a contact switch during the read', async () => {
  const original = confirmSelection(create(), [11], false)
  const current = () => true
  assert.equal(await canCopySelection(original, async () => original, current), true)
  assert.equal(await canCopySelection(original, async () => undefined, current), false)
  const changed = confirmSelection(create('新的发言'), [11], false)
  assert.equal(await canCopySelection(original, async () => changed, current), false)
  const another = { ...original, consent: { ...original.consent, otherId: 'somebody-else' } }
  assert.equal(await canCopySelection(original, async () => another, current), false)
  assert.equal(await canCopySelection(original, async () => { throw new Error('offline') }, current), false)
  let active = true
  const pending = canCopySelection(original, async () => original, () => active)
  active = false
  assert.equal(await pending, false)
  assert.equal(await canCopySelection(undefined, async () => { throw new Error() }, current), true)
})
