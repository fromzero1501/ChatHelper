// SPDX-License-Identifier: AGPL-3.0-only
const ignoreSeparators = /[\p{P}\p{Z}\p{Cf}\s￥¥$]/gu

function fold(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(ignoreSeparators, '')
}

function amounts(text: string): string[] {
  const digits = text.normalize('NFKC').replace(/(?<=\d)[,，\s](?=\d)/gu, '')
  return digits.match(/\d+(?:\.\d+)?/gu) ?? []
}

function canonicalAmount(value: string): string {
  const [whole, fraction = ''] = value.split('.')
  const decimals = fraction.replace(/0+$/, '')
  return decimals ? `${whole}.${decimals}` : whole
}

// Do not send a request if the public goal repeats a literal private constraint.
// This is a conservative text check, not a semantic guarantee about model output.
export function overlapsPrivate(text: string, limits: string): boolean {
  if (!limits.trim()) return false
  const output = fold(text)
  if (!output) return false
  for (const part of limits.split(/[\n，,。；;、]/u)) {
    const literal = part.trim().replace(
      /^(?:请勿|不要|不能|不许|别|不)(?:对外|主动)?(?:透露|告诉对方|提及|说出|说|提|公开|泄露)[：:\s]*/u,
      ''
    )
    const phrase = fold(literal)
    if (phrase && output.includes(phrase)) return true
  }
  const protectedAmounts = amounts(limits)
  if (protectedAmounts.some((amount) => output.includes(fold(amount)))) return true
  // Compare equivalent decimal spellings without rounding or matching a shorter prefix.
  if (!protectedAmounts.some((amount) => amount.endsWith('0') && amount.includes('.'))) return false
  const visible = new Set(amounts(text).map(canonicalAmount))
  return protectedAmounts.some((amount) => visible.has(canonicalAmount(amount)))
}
