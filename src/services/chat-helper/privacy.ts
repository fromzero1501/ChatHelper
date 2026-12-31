// SPDX-License-Identifier: AGPL-3.0-only

import { stripComparisonFormatting } from './history.ts'
import { parseAmount } from './transaction'

const ignoreSeparators = /[\p{P}\p{Z}\s￥¥$]/gu

function normalizeForComparison(text: string): string {
  return stripComparisonFormatting(text.normalize('NFKC')).replace(/\u20E3/gu, '')
}

function fold(text: string): string {
  return normalizeForComparison(text).toLowerCase().replace(ignoreSeparators, '')
}

// Keep grouped prices intact when splitting a list into private phrases.
function normalizePrices(text: string): string {
  return normalizeForComparison(text).replace(/(?<![\d.])\d{1,3}(?:[, \t]+\d{3}(?!\d))+/gu, (price) =>
    price.replace(/[, \t]/gu, '')
  )
}

// Only absorb an unambiguous unit line. Otherwise the number and the next note
// must still be checked independently, even when the combined price is plausible.
function privateLines(text: string): string[] {
  return normalizeForComparison(text)
    .replace(
      /(\d)\s+万(?=(?:元|块钱?|圆)?(?:整|左右|以内|以上|以下|上下)?[ \t]*(?:$|[\r\n\v\f\u2028\u2029,。;、!?]))/gu,
      '$1万'
    )
    .split(/\r\n|[\r\n\v\f\u2028\u2029]/u)
}

function amounts(text: string): string[] {
  // Expand explicit 万 prices before extracting numbers, not in the original message.
  // A wrapped 万 may precede free-form price terms. Exclude common new clauses
  // and nouns, but keep unit prices like 万一件 and 万一台.
  const normalized = normalizePrices(text).replace(
    /(?<![\d.])\d+(?:\.\d+)?(?:[ \t]*万|\s+万(?!一(?![个件台套箱盒天月年辆]|口价)|能胶|里|事|分感谢|不得已|达|花筒|年历))/gu,
    (price) => {
      const parsed = parseAmount(price)
      return parsed.ok ? parsed.amount.normalized : price
    }
  )
  const listed = normalized.match(/\d+(?:\.\d+)?/gu) ?? []
  if (listed.length < 2) return listed

  // Also check split digits, but stop at the decimal fraction. Joining two
  // decimal prices first would turn the second fraction into a standalone amount.
  const joined = normalized.match(/\d+(?:[,\s]+\d+)+(?:\.\d+)?|\d+(?:\.\d+)?/gu) ?? []
  return [...listed, ...joined.map((price) => price.replace(/[,\s]/gu, ''))]
}

// Only strip padding on currency amounts. Keep identifiers intact and expand 万 first.
function paddedPrices(text: string): string[] {
  const prices = normalizePrices(text).matchAll(
    /(?:¥|人民币)[ \t]*(0\d+(?:\.\d+)?)(?!\d|\.\d|\s*万)|(?<![\d.])(0\d+(?:\.\d+)?)(?=[ \t]*(?:元|块|圆|人民币))/gu
  )
  return Array.from(prices, (match) => (match[1] ?? match[2]).replace(/^0+(?=\d)/u, ''))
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
  const lines = privateLines(limits)
  for (const part of lines.flatMap((line) => normalizePrices(line).split(/[,。;、!?]/u))) {
    const literal = part
      .trim()
      .replace(/^(?:请勿|不要|不能|不许|别|不)(?:对外|主动)?(?:透露|告诉对方|提及|说出|说|提|公开|泄露)[：:\s]*/u, '')
    const phrase = fold(literal)
    if (phrase && output.includes(phrase)) return true
  }
  // Preserve the existing joined-digit check and also protect each line independently.
  const protectedAmounts = lines.length === 1 ? amounts(limits) : [...amounts(limits), ...lines.flatMap(amounts)]
  if (protectedAmounts.some((amount) => output.includes(fold(amount)))) return true
  // Compare equivalent decimal spellings without matching a shorter prefix.
  const protectedPrices = paddedPrices(limits)
  const visiblePrices = paddedPrices(text)
  if (
    !protectedPrices.length &&
    !visiblePrices.length &&
    !text.includes('万') &&
    !protectedAmounts.some((amount) => amount.endsWith('0') && amount.includes('.'))
  )
    return false
  const visible = new Set([...amounts(text), ...visiblePrices].map(canonicalAmount))
  return [...protectedAmounts, ...protectedPrices].some((amount) => visible.has(canonicalAmount(amount)))
}
