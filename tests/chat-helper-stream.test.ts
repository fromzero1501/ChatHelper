// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import test from 'node:test'
import { collectReply } from '../src/services/chat-helper/response-stream.ts'
import type { LlmStreamChunk, RunSimpleLlmStreamOptions } from '../packages/node-runtime/src/ai/llm-stream.ts'

test('only explicit normal completion releases streamed text for copying', async (t) => {
  let ending = 'stop'
  const server = new AbortController()
  await t.mock.module('../packages/node-runtime/src/ai/pi-runtime.ts', {
    namedExports: {
      async *streamSimple() {
        yield { type: 'text_delta', delta: '我这边可以' }
        if (ending === 'silent') return
        if (ending === 'cancel') server.abort()
        if (ending === 'error') {
          yield { type: 'error', error: { content: [] } }
          return
        }
        yield { type: 'done', reason: ending === 'cancel' ? 'stop' : ending }
      },
    },
  })
  const { runSimpleLlmStream } = await import('../packages/node-runtime/src/ai/llm-stream.ts')
  for (ending of ['stop', 'length', 'error', 'silent', 'toolUse', 'cancel']) {
    const chunks: LlmStreamChunk[] = []
    await runSimpleLlmStream({
      messages: [],
      apiKey: '',
      piModel: {} as RunSimpleLlmStreamOptions['piModel'],
      abortSignal: server.signal,
      onChunk: (chunk) => chunks.push(chunk),
    })
    assert.equal(chunks[0]?.content, '我这边可以', ending)
    assert.equal(chunks.filter((chunk) => chunk.isFinished).length, 1, ending)
    // A server shutdown does not necessarily abort the still-connected browser.
    const reply = collectReply(new AbortController().signal)
    const finish = () => {
      chunks.forEach(reply.accept)
      return reply.finish()
    }
    if (ending === 'stop') assert.equal(finish(), '我这边可以')
    else assert.throws(finish, /完整/, ending)
    if (ending === 'length') assert.equal(chunks.at(-1)?.finishReason, 'length')
  }
})
