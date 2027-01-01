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

// Remove whole written prices from digit extraction: 8千6百元 protects 8600, not 8 and 6.
// Compare the converted amounts by exact value, never as substrings of other prices.
function splitWrittenPrices(text: string): { rest: string; prices: string[] } {
  const digit = '[0-9零〇一二两三四五六七八九壹贰叁肆伍陆柒捌玖]'
  const unit = '[十百千万拾佰仟]'
  const group = `(?:${digit}|[十百千拾佰仟])+`
  const pattern = new RegExp(
    `(?<![0-9.亿十百千万])(${group}(?:万(?:${group})?)?)[ \t]*(?:[元圆]|块(?!${digit}(?!口价|件|个|台)))(?!钱?[ \t]*${digit}[角毛分])`,
    'gu'
  )
  const prices: string[] = []
  const normalized = normalizePrices(text)
    .replace(/(?:(?:星期|礼拜|周)[一二三四五六]|统一)(?=[零〇一二两三四五六七八九壹贰叁肆伍陆柒捌玖])/gu, ' ')
    .replace(new RegExp(`(?<=${digit})[ \t]+(?=${unit})|(?<=${unit})[ \t]+(?=${digit})`, 'gu'), '')
  const rest = normalized.replace(pattern, (price, raw: string, offset: number) => {
    if (/^\d+万?$/u.test(raw)) return price
    // A single digit followed by 块 can count objects or mean together (一块儿).
    if (raw.length === 1 && price.endsWith('块') && !normalized.startsWith('钱', offset + price.length)) return price
    const value = raw
      .replace(/两/gu, '2')
      .replace(/[零一二三四五六七八九]/gu, (c) => String('零一二三四五六七八九'.indexOf(c)))
      .replace(/[〇壹贰叁肆伍陆柒捌玖]/gu, (c) => String('〇壹贰叁肆伍陆柒捌玖'.indexOf(c)))
      .replace(/[拾佰仟]/gu, (c) => '十百千'['拾佰仟'.indexOf(c)])
    if (/^\d+$/u.test(value) && value.length > 1) return price
    const [first, tail] = value.split('万')
    if (tail && /^[1-9]\d{0,2}$/u.test(tail)) return price
    const high = tail === undefined ? 0 : priceGroup(first)
    const low = priceGroup(tail ?? first)
    if (high === undefined || low === undefined) return price
    prices.push(String(high * 10000 + low))
    return '元'
  })
  return { rest, prices }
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
  // Treat consecutive numbered lines as a list, not as prices. Preserve decimal amounts.
  const lines = privateLines(limits).filter((line) => line.trim())
  const markers = lines.map((line) => /^[ \t]*(?:\((\d{1,2})\)|(\d{1,2})(?:\.(?=[ \t])|[、)]))[ \t]*(?=\S)/u.exec(line))
  const matchesIndex = (index: number) => (markers[index]?.[1] ?? markers[index]?.[2]) === String(index + 1)
  const isList = matchesIndex(0) && matchesIndex(1)
  if (isList) {
    for (const [index, marker] of markers.entries()) {
      if (!marker || !matchesIndex(index)) break
      lines[index] = lines[index].slice(marker[0].length)
    }
  }
  // Paired underscores mark emphasis; any extra trailing underscores belong to the ID.
  const accountLabel =
    /微\s*信(?:\s*号)?\s*(?:[*_]{1,2}\s*)?(?:[】\]]\s*)?[:=是为]\s*(?:\*{1,2}\s*)?(?:[["'“‘「『【(<`]\s*)?(_{1,2})?@?([a-z][a-z0-9_-]{5,19})\1(?![a-z0-9_-])/giu
  // Separate labelled accounts before grouping thousands: sample_8 350元 is not sample_8350.
  const parts = lines.flatMap((line) => {
    const separated = line.replace(accountLabel, '$&:')
    return normalizePrices(separated).split(/[,。;、!?]/u)
  })
  const amountParts: string[] = []
  let hasAccount = false
  for (const part of parts) {
    const instruction = part.replace(/^\s*(?:[-*]\s+|•)/u, '').replace(/\s+/gu, '')
    const protectedText =
      /^(?:请勿|切勿|禁止|不得|请?不要|不能|不许|请?别|不)(?:把|将)(.+)(?:告诉对方|(?:透露|泄露)给对方|说出去)$/u.exec(
        instruction
      )
    const literal =
      protectedText?.[1] ??
      instruction.replace(
        /^(?:请勿|切勿|禁止|不得|请?不要|不能|不许|请?别|不)(?:对外|主动)?(?:[向对跟和]对方)?(?:(?:透露|泄露)(?:给对方)?|告诉对方|提及|说出|说|提|公开)[：:\s]*/u,
        ''
      )
    // Match complete account tokens, including labels embedded in other instructions.
    // Read the token before removing spaces, so a following number stays independent.
    const accounts = [...part.matchAll(accountLabel)].map((match) => match[2])
    const compactAccount = accounts.length
      ? null
      : /^(?:客户的?|我的|私人)?微信号?[:=是为]([a-z][a-z0-9_-]{5,19})$/iu.exec(literal)
    if (compactAccount) accounts.push(compactAccount[1])
    if (accounts.length) {
      hasAccount = true
      const ids = normalizeForComparison(text)
        .toLowerCase()
        .match(/[a-z0-9_-]+/gu)
      // Match Markdown emphasis without stripping underscores that belong to the account.
      for (const account of accounts) {
        const id = account.toLowerCase()
        if (ids?.includes(id) || ids?.includes(`_${id}_`) || ids?.includes(`__${id}__`)) return true
      }
      // Only remove the labelled tokens. A limit on the same line still applies.
      if (!compactAccount) amountParts.push(part.replace(accountLabel, ';'))
      continue
    }
    amountParts.push(part)
    const phrase = fold(literal)
    if (phrase && output.includes(phrase)) return true
  }
  // Exclude account digits without changing the original grouping of ordinary limits.
  const amountLines = hasAccount ? amountParts : lines
  const amountText = isList ? lines.join('\n') : limits
  const privateText = splitWrittenPrices(hasAccount ? amountParts.join(';') : amountText)
  const protectedAmounts = amounts(privateText.rest)
  if (amountLines.length > 1)
    protectedAmounts.push(...amountLines.flatMap((line) => amounts(splitWrittenPrices(line).rest)))
  if (protectedAmounts.some((amount) => output.includes(fold(amount)))) return true
  const visibleText = splitWrittenPrices(text)
  const protectedPrices = [...paddedPrices(privateText.rest), ...privateText.prices]
  const visiblePrices = [...paddedPrices(visibleText.rest), ...visibleText.prices]
  if (
    !protectedPrices.length &&
    !visiblePrices.length &&
    !text.includes('万') &&
    !protectedAmounts.some((amount) => amount.endsWith('0') && amount.includes('.'))
  )
    return false
  const visible = new Set([...amounts(visibleText.rest), ...visiblePrices].map(canonicalAmount))
  return [...protectedAmounts, ...protectedPrices].some((amount) => visible.has(canonicalAmount(amount)))
}
