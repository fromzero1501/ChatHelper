// SPDX-License-Identifier: AGPL-3.0-only

export type ScreenshotLine = { text: string; side: '' | '我' | '对方' }

export function transcribeLines(lines: readonly ScreenshotLine[]): string {
  if (!lines.length) throw new Error('请先录入对话。')
  return lines.map(({ side, text }) => {
    if (side !== '我' && side !== '对方') throw new Error('请逐行确认发言人。')
    if (!text.trim() || /[\r\n\u2028\u2029]/u.test(text)) throw new Error('每行只填写一条非空消息。')
    return `${side}：${text}`
  }).join('\n')
}

export function pastedImage(data: Pick<DataTransfer, 'files'> | null): File | undefined {
  return Array.from(data?.files ?? []).find((file) => file.type.startsWith('image/'))
}

export function createLocalScreenshot(
  urls: Pick<typeof URL, 'createObjectURL' | 'revokeObjectURL'>,
  decode: (url: string) => Promise<{ width: number; height: number }>,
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
