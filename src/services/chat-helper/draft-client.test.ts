// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import test from 'node:test'
import { completeDraft } from './draft-client.ts'

const request = { system: '只输出一条短回复。', user: '{"goal":"砍价"}', signal: new AbortController().signal }

function sse(chunks: unknown[]): Response {
  const body = chunks.map((chunk) => `event: chunk\ndata: ${JSON.stringify(chunk)}\n\n`).join('')
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

async function withFetch<T>(
  handler: (url: string, init: RequestInit) => Promise<Response> | Response,
  run: (calls: Array<{ url: string; init: RequestInit }>) => Promise<T>
): Promise<T> {
  const original = globalThis.fetch
  const calls: Array<{ url: string; init: RequestInit }> = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} })
    return handler(String(input), init ?? {})
  }) as typeof fetch
  try {
    return await run(calls)
  } finally {
    globalThis.fetch = original
  }
}

test('sends one tool-free completion with the default model and returns the completed draft', async () => {
  await withFetch(
    () =>
      sse([
        { content: '', isFinished: false, thinking: '分析过程' },
        { content: '能再', isFinished: false },
        { content: '优惠一点吗？', isFinished: true, finishReason: 'stop' },
      ]),
    async (calls) => {
      assert.equal(await completeDraft(request), '能再优惠一点吗？')
      const url = calls[0]?.url
      const init = calls[0]?.init
      assert.equal(url, '/_web/ai/llm/chat-stream')
      assert.equal(init?.method, 'POST')
      assert.ok(init?.signal instanceof AbortSignal)
      assert.deepEqual(JSON.parse(String(init?.body)), {
        messages: [
          { role: 'system', content: request.system },
          { role: 'user', content: request.user },
        ],
      })
    }
  )
})

test('reports a missing default model as an actionable error without echoing the response', async () => {
  await withFetch(
    () =>
      new Response(JSON.stringify({ success: false, error: 'LLM service not configured: secret-token' }), {
        status: 400,
      }),
    async () => {
      await assert.rejects(
        () => completeDraft(request),
        (error: unknown) => error instanceof Error && error.message.includes('配置') && !error.message.includes('secret-token')
      )
    }
  )
})

test('does not expose provider error text or a partial draft', async () => {
  const cases: unknown[][] = [
    [{ content: '尚未结束', isFinished: false, finishReason: 'stop' }],
    [{ content: '标记格式错误', isFinished: 'false', finishReason: 'stop' }],
    [
      { content: '缺少结束原因', isFinished: true },
      { content: '', isFinished: true, finishReason: 'stop' },
    ],
    [
      { content: '最高5400元', isFinished: false },
      { content: '', isFinished: true, finishReason: 'error', error: 'provider echoed 最高5400元' },
    ],
    [{ content: '半句', isFinished: false }, { content: '', isFinished: true, finishReason: 'length' }],
    [{ content: '没有收尾', isFinished: false }],
  ]
  for (const chunks of cases) {
    await withFetch(
      () => sse(chunks),
      async () => {
        await assert.rejects(
          () => completeDraft(request),
          (error: unknown) =>
            error instanceof Error && error.message.includes('完整') && !error.message.includes('5400') && !error.message.includes('provider')
        )
      }
    )
  }
})

test('does not reach the model when the caller is already cancelled', async () => {
  const controller = new AbortController()
  controller.abort()
  await withFetch(
    () => {
      throw new Error('should not request')
    },
    async (calls) => {
      await assert.rejects(
        () => completeDraft({ ...request, signal: controller.signal }),
        (error: unknown) => error instanceof Error && error.name === 'AbortError'
      )
      assert.equal(calls.length, 0)
    }
  )
})

test('aborts the in-flight completion when the caller cancels', async () => {
  const controller = new AbortController()
  const started = Promise.withResolvers<void>()
  await withFetch(
    (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        started.resolve()
        init.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
      }),
    async (calls) => {
      const pending = completeDraft({ ...request, signal: controller.signal })
      await started.promise
      controller.abort()
      await assert.rejects(
        pending,
        (error: unknown) => error instanceof Error && error.name === 'AbortError'
      )
      assert.equal(calls[0]?.init.signal?.aborted, true)
    }
  )
})
