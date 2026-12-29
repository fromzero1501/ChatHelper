// SPDX-License-Identifier: AGPL-3.0-only
const ignoreSeparators = /[\p{P}\p{Z}\p{Cf}\s￥¥$]/gu

function fold(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(ignoreSeparators, '')
}

function amounts(text: string): string[] {
  const digits = text.normalize('NFKC').replace(/(?<=\d)[,，\s](?=\d)/gu, '')
  return (digits.match(/\d+(?:\.\d+)?/gu) ?? []).map(fold)
}

// Do not send a request if the public goal repeats a literal private constraint.
// This is a conservative text check, not a semantic guarantee about model output.
export function overlapsPrivate(text: string, limits: string): boolean {
  if (!limits.trim()) return false
  const output = fold(text)
  if (!output) return false
  for (const part of limits.split(/[\n，,。；;、]/u)) {
    const phrase = fold(part.replace(/^(?:请勿|不要|不能|不许|别|不)(?:对外)?(?:透露|告诉对方|提及|说出|说|提|公开|泄露)[：:\s]*/u, ''))
    if (phrase && output.includes(phrase)) return true
  }
  return amounts(limits).some((amount) => output.includes(amount))
}
