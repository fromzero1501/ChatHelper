// SPDX-License-Identifier: AGPL-3.0-only
import type { CompleteDraft } from './reply'
import { fetchSSE } from '../utils/sse'
import { collectReply, type ReplyChunk } from './response-stream'

const CHAT_STREAM_URL = '/_web/ai/llm/chat-stream'
const missingConfigError = '尚未配置可用的默认模型，请先在设置中完成模型配置后重试。'
const incompleteDraftError = '没有收到完整建议，请重试。'
const failedDraftError = '生成未完成，请检查模型连接后重试。'

function createAbortError(): Error {
  const error = new Error('已取消本次建议。')
  error.name = 'AbortError'
  return error
}

function isMissingConfig(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith('SSE request failed: HTTP 400')
}

// Single turn, no tools, no history: the server resolves the default assistant model.
export const completeDraft: CompleteDraft = async ({ system, user, signal }) => {
  if (signal.aborted) throw createAbortError()

  const controller = new AbortController()
  const abort = () => controller.abort()
  signal.addEventListener('abort', abort, { once: true })
  const reply = collectReply(controller.signal)
  let failure: unknown

  try {
    await fetchSSE({
      url: CHAT_STREAM_URL,
      body: {
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      },
      signal: controller.signal,
      onEvent: ({ data }) => {
        try {
          const chunk = JSON.parse(data) as ReplyChunk
          reply.accept(chunk)
        } catch {
          failure = new Error(incompleteDraftError)
          controller.abort()
        }
      },
    })
  } catch (error) {
    if (signal.aborted) throw createAbortError()
    if (failure) throw failure
    if (isMissingConfig(error)) throw new Error(missingConfigError)
    throw new Error(failedDraftError)
  } finally {
    signal.removeEventListener('abort', abort)
  }

  if (signal.aborted) throw createAbortError()
  if (failure) throw failure
  return reply.finish()
}
