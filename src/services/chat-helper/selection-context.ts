// SPDX-License-Identifier: AGPL-3.0-only
import type { ApprovedContext } from './context-draft'
import type { SessionHistoryPreviewResult } from './history-source'
import type { HistorySelectionInput } from './history'
import { approvedExcerpts, hasInlineQuote } from './preview'

export type ReadyPreview = Extract<SessionHistoryPreviewResult, { status: 'ready' }>

export function asHistoryInput(preview: ReadyPreview): HistorySelectionInput {
  const { sessionId, meId, otherId, selection } = preview
  return {
    sessionId,
    meId,
    otherId,
    ...(selection.manualEntry ? { manualEntry: true as const } : {}),
    messages: selection.messages,
    recentLimit: selection.messages.length,
  }
}

export function confirmSelection(preview: ReadyPreview, ids: readonly number[], useStyle: boolean): ApprovedContext {
  const input = asHistoryInput(preview)
  const wanted = new Set(ids)
  const { sessionId, meId, otherId } = preview
  const approved = preview.selection.messages
    .filter((row) => wanted.has(row.messageId))
    .map(({ messageId, senderId, sessionId, content }) => ({ messageId, senderId, sessionId, content }))
  const consent = { sessionId, meId, otherId, approved }
  if (wanted.size !== ids.length || approved.length !== ids.length || approvedExcerpts(input, consent).length !== ids.length) {
    throw new Error('选中的消息已变化，请重新预览。')
  }
  return { input, consent, useStyle: useStyle && !input.manualEntry }
}

function sameStyleSamples(before: HistorySelectionInput, after: HistorySelectionInput): boolean {
  if (before.manualEntry || after.manualEntry) return false
  // Compare only sent samples used by the preview. Selected quotes are checked separately.
  const samples = (source: HistorySelectionInput) =>
    source.messages
      .filter((row) => String(row.senderId) === String(source.meId) && !hasInlineQuote(row.content ?? ''))
      .map((row) => [row.sessionId, row.messageId, row.timestamp, row.content])
  return JSON.stringify(samples(before)) === JSON.stringify(samples(after))
}

export function refreshSelection(previous: ApprovedContext, latest: SessionHistoryPreviewResult): ApprovedContext {
  if (
    latest.status !== 'ready' || latest.sessionId !== previous.consent.sessionId ||
    latest.meId !== previous.consent.meId || latest.otherId !== previous.consent.otherId
  ) {
    throw new Error('聊天对象发生变化，请重新选择。')
  }
  const input = asHistoryInput(latest)
  if (approvedExcerpts(input, previous.consent).length !== previous.consent.approved.length) {
    throw new Error('聊天记录已更新，请重新选择。')
  }
  if (previous.useStyle && !sameStyleSamples(previous.input, input)) {
    throw new Error('本人发言已更新，请重新预览表达习惯。')
  }
  return previous
}

// The clipboard is a separate user action. Never rely on validation from an earlier generation.
export async function canCopySelection(
  expected: ApprovedContext | undefined,
  load: () => Promise<ApprovedContext | undefined>,
  isCurrent: () => boolean
): Promise<boolean> {
  if (!isCurrent()) return false
  if (!expected) return true
  try {
    const current = await load()
    if (!current || !isCurrent() || current.useStyle !== expected.useStyle) return false
    const a = expected.consent
    const b = current.consent
    if (a.sessionId !== b.sessionId || a.meId !== b.meId || a.otherId !== b.otherId) return false
    if (a.approved.length !== b.approved.length) return false
    const selected = new Set(b.approved.map((row) => row.messageId))
    if (selected.size !== a.approved.length || a.approved.some((row) => !selected.has(row.messageId))) return false
    if (expected.useStyle && !sameStyleSamples(expected.input, current.input)) return false
    const before = approvedExcerpts(expected.input, a)
    const after = approvedExcerpts(current.input, b)
    return before.length === a.approved.length && JSON.stringify(before) === JSON.stringify(after)
  } catch {
    return false
  }
}
