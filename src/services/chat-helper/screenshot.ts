// SPDX-License-Identifier: AGPL-3.0-only
import { isQuotableContent } from './history.ts'

export type ScreenshotLine = { text: string; side: '' | '我' | '对方' }

export const MAX_SCREENSHOT_LINES = 100
export const MAX_SCREENSHOT_CHARS = 12000

export function isScreenshotLineText(text: string): boolean {
  return isQuotableContent(text) && !/[\r\n\v\f\u2028\u2029]/u.test(text)
}

export function screenshotUsage(lines: readonly ScreenshotLine[]) {
  const characters = lines.reduce((sum, row) => sum + row.text.length, 0)
  const count = lines.length
  return { count, characters, exceedsLimit: count > MAX_SCREENSHOT_LINES || characters > MAX_SCREENSHOT_CHARS }
}

export function transcribeLines(lines: readonly ScreenshotLine[]): string {
  if (!lines.length) throw new Error('请先录入对话。')
  if (screenshotUsage(lines).exceedsLimit) {
    throw new Error('截图文字最多 100 行、12000 字，请分批添加。')
  }
  return lines
    .map(({ side, text }) => {
      if (side !== '我' && side !== '对方') throw new Error('请逐行确认发言人。')
      if (!isScreenshotLineText(text)) throw new Error('每行只填写一条非空消息。')
      return `${side}：${text}`
    })
    .join('\n')
}

// Never infer a speaker when joining visual lines of a wrapped message.
export function mergeScreenshotLines(first: ScreenshotLine, second: ScreenshotLine): ScreenshotLine {
  if (first.side && second.side && first.side !== second.side) throw new Error('不同发言人的消息不能合并。')
  if (!isScreenshotLineText(first.text) || !isScreenshotLineText(second.text)) {
    throw new Error('请先填写两条非空的单行原文。')
  }
  return {
    side: first.side === second.side ? first.side : '',
    text: first.text + second.text,
  }
}

export function pastedImage(data: Pick<DataTransfer, 'files'> | null): File | undefined {
  return Array.from(data?.files ?? []).find((file) => file.type.startsWith('image/'))
}

export function createLocalScreenshot(
  urls: Pick<typeof URL, 'createObjectURL' | 'revokeObjectURL'>,
  decode: (url: string) => Promise<{ width: number; height: number }>
) {
  let epoch = 0
  let active = ''
  function clear() {
    epoch++
    if (active) urls.revokeObjectURL(active)
    active = ''
  }

  async function replace(file: File): Promise<string | undefined> {
    clear()
    const ticket = epoch
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || !file.size || file.size > 12 * 1024 * 1024) {
      throw new Error('请选择不超过 12 MB 的 PNG、JPEG 或 WebP 截图。')
    }
    try {
      active = urls.createObjectURL(file)
      const size = await decode(active)
      if (ticket !== epoch) return
      if (!(size.width > 0 && size.height > 0 && size.width * size.height <= 32000000)) throw new Error()
      return active
    } catch {
      if (ticket !== epoch) return
      clear()
      throw new Error('图片无法显示或尺寸过大，请裁剪后重试。')
    }
  }
  return { clear, replace }
}

// Native detection is optional. Never send pixels to a remote fallback.
export interface LocalTextDetector {
  detect(image: HTMLImageElement): Promise<readonly { rawValue: string }[]>
}

export function localTextDetector(): LocalTextDetector | undefined {
  const api = globalThis as typeof globalThis & { TextDetector?: new () => LocalTextDetector }
  try {
    if (typeof api.TextDetector !== 'function') return
    const detector = new api.TextDetector()
    return typeof detector.detect === 'function' ? detector : undefined
  } catch {
    return undefined
  }
}

export async function recognizeScreenshot(
  detector: LocalTextDetector,
  image: HTMLImageElement
): Promise<ScreenshotLine[]> {
  return splitTranscript(await detector.detect(image))
}

export function splitTranscript(blocks: readonly { rawValue: string }[]): ScreenshotLine[] {
  const result: ScreenshotLine[] = []
  let length = 0
  for (const block of blocks) {
    if (typeof block?.rawValue !== 'string') throw new Error('Invalid detection result')
    for (const text of block.rawValue.split(/\r\n|[\r\n\v\f\u2028\u2029]/u)) {
      if (!isQuotableContent(text)) continue
      length += text.length
      if (result.length >= MAX_SCREENSHOT_LINES || length > MAX_SCREENSHOT_CHARS)
        throw new Error('Crop the screenshot first')
      result.push({ text, side: '' })
    }
  }
  return result
}
