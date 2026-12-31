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

// Parse a group below 万. Do not guess omitted units in colloquial amounts like 一百二.
function priceGroup(group: string): number | undefined {
  if (/^\d{1,4}$/u.test(group)) return Number(group)
  if (!group) return 0
  const match = /^(?:([1-9])千)?(?:0?([1-9])百)?(?:0?([1-9]?)十)?(0?[1-9])?$/u.exec(group)
  if (!match) return
  const [, thousands, hundreds, tens, ones] = match
  if (ones?.length === 1 && tens === undefined) return
  const tenCount = tens === '' ? 1 : Number(tens ?? 0)
  return Number(thousands ?? 0) * 1000 + Number(hundreds ?? 0) * 100 + tenCount * 10 + Number(ones ?? 0)
}

// Match currency before transliterating, so 周一800元 never turns into 1800元.
function writtenPrices(text: string): string[] {
  const numeral = '[零〇一二两三四五六七八九十百千壹贰叁肆伍陆柒捌玖拾佰仟]'
  const group = `(?:${numeral}|[0-9])+`
  const fraction = '(?![ \t]*[0-9零〇一二两三四五六七八九壹贰叁肆伍陆柒捌玖][角毛分])'
  const pattern = new RegExp(
    `(?<![0-9.亿十百千万])(${group}(?:[ \t]*万(?:[ \t]*${group})?)?)[ \t]*(?:[元圆]${fraction}|块(?![0-9零〇一二两三四五六七八九](?!口价|件|个|台)))`,
    'gu'
  )
  const prices: string[] = []
  // Keep a weekday or 统一 from becoming the leading digit of the following price.
  const normalized = normalizePrices(text).replace(
    /(?:(?:星期|礼拜|周)[一二三四五六]|统一)(?=[零〇一二两三四五六七八九壹贰叁肆伍陆柒捌玖])/gu,
    ' '
  )
  for (const match of normalized.matchAll(pattern)) {
    const [price, raw] = match
    if (/^\d+$/u.test(raw)) continue
    if (
      price.endsWith('块') &&
      /^钱[ \t]*[0-9零〇一二两三四五六七八九壹贰叁肆伍陆柒捌玖][角毛分]/u.test(
        normalized.slice(match.index + price.length)
      )
    )
      continue
    // A single written digit with 块 may count objects or mean together (一块儿).
    if (raw.length === 1 && price.endsWith('块') && !normalized.startsWith('钱', match.index + price.length)) continue
    const value = raw
      .replace(/[ \t]*万[ \t]*/gu, '万')
      .replace(/两/gu, '2')
      .replace(/[零一二三四五六七八九]/gu, (c) => String('零一二三四五六七八九'.indexOf(c)))
      .replace(/[〇壹贰叁肆伍陆柒捌玖]/gu, (c) => String('〇壹贰叁肆伍陆柒捌玖'.indexOf(c)))
      .replace(/[拾佰仟]/gu, (c) => '十百千'['拾佰仟'.indexOf(c)])
    if (/^\d+$/u.test(value) && value.length > 1) continue
    const [first, rest] = value.split('万')
    if (rest && /^[1-9]\d{0,2}$/u.test(rest)) continue
    const high = rest === undefined ? 0 : priceGroup(first)
    const low = priceGroup(rest ?? first)
    if (high !== undefined && low !== undefined) prices.push(String(high * 10000 + low))
  }
  return prices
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
  const protectedPrices = [...paddedPrices(limits), ...writtenPrices(limits)]
  const visiblePrices = [...paddedPrices(text), ...writtenPrices(text)]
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
