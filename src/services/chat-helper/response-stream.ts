// SPDX-License-Identifier: AGPL-3.0-only

export interface ReplyChunk {
  content?: string
  isFinished?: boolean
  finishReason?: 'stop' | 'length' | 'error'
  error?: string
  thinking?: string
}

// Only a complete reply is safe to expose to the copy action.
export function collectReply(signal: AbortSignal) {
  let text = ''
  let state: 'pending' | 'complete' | 'failed' = 'pending'
  function fail(): never {
    text = ''
    state = 'failed'
    throw new Error('没有收到完整建议，请重试。')
  }
  function accept(chunk: ReplyChunk) {
    if (signal.aborted || state !== 'pending' || !chunk || typeof chunk !== 'object') fail()
    if (chunk.error || (chunk.finishReason !== undefined && chunk.finishReason !== 'stop')) fail()
    // Older responses may omit the flag. When present it must agree with the terminal reason.
    if (chunk.isFinished !== undefined && chunk.isFinished !== (chunk.finishReason === 'stop')) fail()
    if (chunk.content !== undefined && typeof chunk.content !== 'string') fail()
    text += chunk.content ?? ''
    if (text.length > 8192) fail()
    if (chunk.finishReason === 'stop') state = 'complete'
  }
  function finish() {
    if (signal.aborted || state !== 'complete' || !text.trim()) fail()
    const result = text.trim()
    text = ''
    return result
  }
  return { accept, finish }
}
