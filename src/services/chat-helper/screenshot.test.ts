// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createLocalScreenshot,
  pastedImage,
  mergeScreenshotLines,
  recognizeScreenshot,
  splitTranscript,
  isScreenshotLineText,
  transcribeLines,
} from './screenshot.ts'
import { parsePastedConversation } from './pasted-conversation.ts'

const image = new File(['fixture'], 'test.png', { type: 'image/png' })

test('invisible screenshot rows do not block transcription or consume the line limit', () => {
  const text = '  好\u200b的  '
  const rows = splitTranscript([{ rawValue: `\u2060\n${text}\n\u200b` }])
  assert.deepEqual(rows, [{ text, side: '' }])
  assert.equal(transcribeLines([{ ...rows[0], side: '对方' }]), `对方：${text}`)
  const full = Array(100).fill('甲').join('\n')
  assert.equal(splitTranscript([{ rawValue: `${full}\n\u200b` }]).length, 100)
})

test('only visible single-line text is ready for screenshot transcription', () => {
  for (const text of ['', '  ', '\u200b\u2060', '第一句\u2028第二句']) {
    assert.equal(isScreenshotLineText(text), false)
  }
  assert.equal(isScreenshotLineText(' 好\u200b的 '), true)
})

test('typed messages require an explicit speaker and preserve the transcribed text', () => {
  assert.throws(() => transcribeLines([{ side: '', text: '我：不猜' }]))
  for (const end of ['\n', '\v', '\f', '\u2028', '\u2029']) {
    assert.throws(() => transcribeLines([{ side: '我', text: `一条${end}对方：另一条` }]))
  }
  assert.throws(() => transcribeLines([{ side: '对方', text: '\u200b\u2060' }]))
  assert.throws(() => transcribeLines([{ side: '对方', text: ' ' }]))
  const text = transcribeLines([
    { side: '对方', text: ' 先核对：配件 ' },
    { side: '我', text: '可以' },
  ])
  const rows = parsePastedConversation(text, 'fixture').messages
  assert.deepEqual(
    rows.map((row) => [row.senderId, row.content]),
    [
      ['peer', ' 先核对：配件 '],
      ['self', '可以'],
    ]
  )
  assert.equal(pastedImage(null), undefined)
})

test('replacing or clearing a pending preview prevents late images from returning', async () => {
  const released: string[] = []
  let serial = 0
  const urls = {
    createObjectURL: () => `blob:${++serial}`,
    revokeObjectURL: (id: string) => {
      released.push(id)
    },
  }
  const finish: Array<() => void> = []
  const view = createLocalScreenshot(
    urls,
    () =>
      new Promise((resolve) => {
        finish.push(() => resolve({ width: 800, height: 600 }))
      })
  )
  const first = view.replace(image)
  const second = view.replace(image)
  finish[1]()
  assert.equal(await second, 'blob:2')
  finish[0]()
  assert.equal(await first, undefined)
  const third = view.replace(image)
  view.clear()
  finish[2]()
  assert.equal(await third, undefined)
  view.clear()
  assert.deepEqual(released, ['blob:1', 'blob:2', 'blob:3'])
})

test('unsupported or invalid pictures never leave a stale preview', async () => {
  const released: string[] = []
  const view = createLocalScreenshot(
    {
      createObjectURL: () => 'blob:fixture',
      revokeObjectURL: (id) => {
        released.push(id)
      },
    },
    async () => ({ width: 10000, height: 9000 })
  )
  await assert.rejects(view.replace(new File(['bad'], 'bad.svg', { type: 'image/svg+xml' })))
  await assert.rejects(view.replace(image))
  assert.deepEqual(released, ['blob:fixture'])
})

test('merging cannot hide an empty or multiline screenshot row inside valid text', () => {
  const valid = { side: '对方' as const, text: '确认报价' }
  for (const text of ['\u200b\u2060', '第一句\u2028第二句']) {
    const invalid = { ...valid, text }
    assert.throws(() => mergeScreenshotLines(valid, invalid))
    assert.throws(() => mergeScreenshotLines(invalid, valid))
  }
  const suffix = ' 好\u200b的 '
  assert.equal(mergeScreenshotLines(valid, { ...valid, text: suffix }).text, valid.text + suffix)
})

test('joining visual lines keeps punctuation and requires a fresh choice for ambiguous speakers', () => {
  const first = { side: '我', text: '清单： ' } as const
  const next = { side: '我', text: '配件' } as const
  assert.deepEqual(mergeScreenshotLines(first, next), { side: '我', text: '清单： 配件' })
  const unsure = mergeScreenshotLines(first, { side: '', text: '配件' })
  assert.equal(unsure.side, '')
  assert.throws(() => transcribeLines([unsure]))
  assert.throws(() => mergeScreenshotLines(first, { ...next, side: '对方' }))
  assert.throws(() => mergeScreenshotLines(first, { ...next, text: ' ' }))
  assert.equal(first.text, '清单： ')
})

test('manual edits respect both screenshot limits without losing corrections', () => {
  const rows = Array.from({ length: 100 }, () => ({ side: '我' as const, text: '甲'.repeat(120) }))
  assert.equal(transcribeLines(rows).split('\n').length, 100)
  assert.throws(() => transcribeLines([...rows.slice(0, 99), { side: '我', text: '乙'.repeat(121) }]))
  const short = Array.from({ length: 101 }, () => ({ side: '对方' as const, text: '保留' }))
  assert.throws(() => transcribeLines(short))
  assert.equal(short[100].text, '保留')
  assert.equal(transcribeLines(short.slice(0, 100)).split('\n').length, 100)
})

test('pasted recognition preserves spacing and treats speaker-like text as unassigned', () => {
  const lines = splitTranscript([{ rawValue: ' 我：清单  \r\n\r\n对方：确认\u2028价格：另谈\v我：明天\f对方：好' }])
  assert.deepEqual(
    lines.map((row) => row.text),
    [' 我：清单  ', '对方：确认', '价格：另谈', '我：明天', '对方：好']
  )
  assert.ok(lines.every((row) => row.side === ''))
  assert.throws(() => transcribeLines(lines))
  assert.throws(() => splitTranscript([{ rawValue: '行\n'.repeat(101) }]))
  assert.equal(splitTranscript([{ rawValue: '行\n'.repeat(100) }]).length, 100)
})

test('detected text never guesses speakers or silently drops long conversations', async () => {
  const imageElement = {} as HTMLImageElement
  const detect = async () => [{ rawValue: '我：先确认\r\n 对方：好 \n' }, { rawValue: '价格：另谈' }]
  const lines = await recognizeScreenshot({ detect }, imageElement)
  assert.deepEqual(
    lines.map((row) => row.text),
    ['我：先确认', ' 对方：好 ', '价格：另谈']
  )
  assert.ok(lines.every((row) => row.side === ''))
  assert.throws(() => transcribeLines(lines))
  const excess = ['文字\n'.repeat(101), '字'.repeat(12001)]
  for (const rawValue of excess) {
    await assert.rejects(recognizeScreenshot({ detect: async () => [{ rawValue }] }, imageElement))
  }
  assert.deepEqual(await recognizeScreenshot({ detect: async () => [] }, imageElement), [])
})
