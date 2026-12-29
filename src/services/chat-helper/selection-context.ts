// SPDX-License-Identifier: AGPL-3.0-only
import type { ApprovedContext } from './context-draft'
import type { SessionHistoryPreviewResult } from './history-source'
import type { HistorySelectionInput } from './history'
import { approvedExcerpts } from './preview'

export type ReadyPreview = Extract<SessionHistoryPreviewResult, { status: 'ready' }>

export function asHistoryInput(preview: ReadyPreview): HistorySelectionInput {
  const { sessionId, meId, otherId, selection } = preview
  return { sessionId, meId, otherId, messages: selection.messages, recentLimit: selection.messages.length }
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
  return { input, consent, useStyle }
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
  return { ...previous, input }
}
