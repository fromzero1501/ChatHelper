// SPDX-License-Identifier: AGPL-3.0-only

import { stripComparisonFormatting } from './history.ts'

/** 1 yuan = 10^AMOUNT_SCALE fixed-point units. */
export const AMOUNT_SCALE = 6

export type TradeSide = 'buy' | 'sell' | 'unknown'

export type AmountParseError = 'empty' | 'invalid' | 'negative' | 'too_precise'

export interface ParsedAmount {
  /** Exact yuan amount in 10^-6 units. Never use floating point for comparisons. */
  units: bigint
  /** Canonical decimal text with trailing zeros removed, e.g. "12000" or "12000.5". */
  normalized: string
}

export type AmountParseResult = { ok: true; amount: ParsedAmount } | { ok: false; reason: AmountParseError }

export type QuoteReviewStatus = 'within_limit' | 'violates_limit' | 'no_limit' | 'manual_review'

export type QuoteReviewReason =
  | 'within_limit'
  | 'above_max'
  | 'below_floor'
  | 'no_limit'
  | 'side_unknown'
  | 'quote_invalid'
  | 'limit_invalid'

export interface QuoteReview {
  status: QuoteReviewStatus
  reason: QuoteReviewReason
  /** True only when the quote is proven to satisfy an explicitly configured limit. */
  withinLimit: boolean
  /** True when a person must verify the quote before relying on this result. */
  manualReview: boolean
  /** False when sending the quote would violate a known private limit or needs manual review. */
  canSend: boolean
}

export interface QuoteReviewInput {
  /** Explicit side; never infer from counterparty text. */
  side: TradeSide
  /** Quoted price in yuan, e.g. "1.2万", "12,000", "１２０００". */
  quote: string | number
  /** Buyer's private ceiling; ignored unless side is 'buy'. Never send to the model. */
  maxPrice?: string | number
  /** Seller's private floor; ignored unless side is 'sell'. Never send to the model. */
  floorPrice?: string | number
}

const SCALE_UNITS = 10n ** BigInt(AMOUNT_SCALE)

function formatUnits(units: bigint): string {
  const whole = units / SCALE_UNITS
  const fraction = (units % SCALE_UNITS).toString().padStart(AMOUNT_SCALE, '0').replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : whole.toString()
}

/**
 * Parses a yuan amount into exact decimal fixed-point units.
 * Accepts full-width digits/punctuation (NFKC), thousands commas, a Chinese 万 multiplier,
 * and optional currency markers/units (¥, 元, 块, 圆, 人民币, 整).
 */
export function parseAmount(raw: string | number): AmountParseResult {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return { ok: false, reason: 'invalid' }
    raw = String(raw)
  }
  const text = raw.normalize('NFKC').trim().replace(/\s+/g, '')
  if (!text) return { ok: false, reason: 'empty' }
  if (/^[-−]/.test(text)) return { ok: false, reason: 'negative' }
  const body = text.replace(/^(?:[¥￥]|人民币)/, '').replace(/(?:元人民币|[元块圆]整|块钱|元|块|圆|整)$/, '')
  const match = /^((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(万)?$/.exec(body)
  if (!match) return { ok: false, reason: 'invalid' }
  const mantissa = match[1]
  const isWan = Boolean(match[2])
  const [integerPartRaw, fractionRaw = ''] = mantissa.split('.')
  const digits = integerPartRaw.replace(/,/g, '') + fractionRaw
  const factor = isWan ? 10000n : 1n
  const scaled = BigInt(digits) * factor
  const shift = AMOUNT_SCALE - fractionRaw.length
  let units: bigint
  if (shift >= 0) {
    units = scaled * 10n ** BigInt(shift)
  } else {
    const divisor = 10n ** BigInt(-shift)
    if (scaled % divisor !== 0n) return { ok: false, reason: 'too_precise' }
    units = scaled / divisor
  }
  return { ok: true, amount: { units, normalized: formatUnits(units) } }
}

/**
 * Detects the first-person side from an explicit statement only.
 * Questions about the side, hedged statements, and mentions of the counterparty yield unknown.
 */
export function detectTradeSide(text: string): TradeSide {
  const normalized = text.normalize('NFKC')
  if (/还是|买不买|卖不卖|买或卖|卖或买|不确定|不知道|没定|待定|拿不准/.test(normalized)) return 'unknown'
  const buy =
    /(?:我|本人|我们)(?:这边|这方|方)?(?:是|作为|属于|当|做)?(?:一个|一名|个人)?(?:买家|买方|买受人|购买方|采购方|收货方|收货人|买入方|买入)|(?:我|本人|我们)(?:这边|这方)?(?:要|想|打算|准备|负责|来)?(?:买|购买|采购|收购|买入)/.test(
      normalized
    )
  const sell =
    /(?:我|本人|我们)(?:这边|这方|方)?(?:是|作为|属于|当|做)?(?:一个|一名|个人)?(?:卖家|卖方|出卖方|出售方|供货方|发货方|发货人|卖出方|卖出|商家)|(?:我|本人|我们)(?:这边|这方)?(?:要|想|打算|准备|负责|来)?(?:卖|出售|转让|出手|供货|卖出)/.test(
      normalized
    )
  if (buy && sell) return 'unknown'
  return buy ? 'buy' : sell ? 'sell' : 'unknown'
}

function isUnset(value: string | number | undefined | null): boolean {
  return value === undefined || value === null || (typeof value === 'string' && value.trim() === '')
}

function manual(reason: QuoteReviewReason): QuoteReview {
  return { status: 'manual_review', reason, withinLimit: false, manualReview: true, canSend: false }
}

/**
 * Reviews a quoted price against the private limit for the explicit side.
 * A missing limit yields no_limit (no inferred limit). Any uncertainty yields manual_review.
 */
export function reviewQuote(input: QuoteReviewInput): QuoteReview {
  if (input.side !== 'buy' && input.side !== 'sell') return manual('side_unknown')
  const quote = parseAmount(input.quote)
  if (!quote.ok) return manual('quote_invalid')
  const limitRaw = input.side === 'buy' ? input.maxPrice : input.floorPrice
  if (isUnset(limitRaw))
    return { status: 'no_limit', reason: 'no_limit', withinLimit: false, manualReview: false, canSend: true }
  const limit = parseAmount(limitRaw as string | number)
  if (!limit.ok) return manual('limit_invalid')
  if (input.side === 'buy') {
    if (quote.amount.units > limit.amount.units) {
      return { status: 'violates_limit', reason: 'above_max', withinLimit: false, manualReview: false, canSend: false }
    }
    return { status: 'within_limit', reason: 'within_limit', withinLimit: true, manualReview: false, canSend: true }
  }
  if (quote.amount.units < limit.amount.units) {
    return { status: 'violates_limit', reason: 'below_floor', withinLimit: false, manualReview: false, canSend: false }
  }
  return { status: 'within_limit', reason: 'within_limit', withinLimit: true, manualReview: false, canSend: true }
}

/**
 * Model-safe projection: status and reason codes only. Never includes private limit amounts.
 */
export function toModelQuoteContext(review: QuoteReview): { status: QuoteReviewStatus; reason: QuoteReviewReason } {
  return { status: review.status, reason: review.reason }
}

export type DraftPriceCheck = 'inactive' | 'manual_review' | 'above_max' | 'below_floor' | 'amount_in_range'

// Only compare one explicit CNY amount. A result about an amount is never approval of the whole draft.
export function reviewDraftPrice(draft: string, side: 'buy' | 'sell' | '', limit: string): DraftPriceCheck {
  if (!draft.trim() || !side || !limit.trim()) return 'inactive'
  const value = draft.normalize('NFKC')
  if (!parseAmount(limit).ok) return 'manual_review'
  // Multiple figures, fees, ranges and unit prices cannot be compared as a single total.
  // Compact qualifiers only; separate numeric figures must stay separate.
  const qualifiers = stripComparisonFormatting(value).replace(/\s+/gu, '')
  if (
    /[零〇一二三四五六七八九十百千亿两半几数壹贰叁肆伍陆柒捌玖拾佰仟]+(?:元|块|圆)|[约余多起至]|折(?!后(?:总价|成交价|价)(?:为|是|:)?(?:人民币|¥)?\d)|[一二三四五六七八九十两]折|以上|以下|至少|最多|超过|不到|左右|大概|另加|运费|邮费|定金|订金|尾款|补差|分期|每|单价|含税|不含|外币|美元|美金|日元|韩元|欧元|港元|加元|澳元|台币|港币|英镑|[$€£%+~–—负−-]/u.test(
      qualifiers
    )
  )
    return 'manual_review'
  // A single figure can describe one installment or one person’s share.
  if (
    /(?:首|第[一二三四五六七八九十]+|最后一)[笔期](?:支付|付款|付|款)?(?:为|是|:)?(?:人民币|¥)?\d/u.test(qualifiers) ||
    /分[两二三四五六七八九十几数]*(?:笔|次|批|期)|[两二三四五六七八九十几数]+笔/u.test(qualifiers) ||
    /先(?:支付|付款|付|给|转账|转)(?:人民币|¥)?\d/u.test(qualifiers) ||
    /各自?(?:支付|付款|付|出|收|承担|转账|转)?(?:人民币|¥)?\d/u.test(qualifiers)
  ) {
    return 'manual_review'
  }
  // A discount is not the price after discount (优惠价 or 优惠后).
  if (
    /(?:(?:优惠券?|抵扣|立减|便宜|节省|省)(?:了|:)?|面值(?:为|是|:)?)(?:人民币|¥)?\d/u.test(qualifiers) ||
    /\d万?(?:元|块|圆)(?:钱|人民币)?的?优惠券/u.test(qualifiers)
  ) {
    return 'manual_review'
  }
  // A cap, floor or estimate is not an agreed total. Match qualifiers adjacent to the amount.
  if (
    /(?:高于|低于|(?:最[高低](?:报价|价)?|保底|底价|上限|下限|封顶)(?:为|是|:)?)(?:人民币|¥)?\d/u.test(qualifiers) ||
    /\d万?(?:元|块|圆)(?:钱|人民币)?(?:上下(?!班)|以内|出头|不等|封顶|打底|底价|保底|最[高低])/u.test(qualifiers)
  ) {
    return 'manual_review'
  }
  // A fractional tail such as 80元五角 or 80块五 is not an integer quote.
  if (
    /(?:元|圆|块钱?)[零〇一二三四五六七八九两壹贰叁肆伍陆柒捌玖]+(?:角|毛|分)|块钱?[一二三四五六七八九两](?!口价)/u.test(
      qualifiers
    )
  ) {
    return 'manual_review'
  }
  if (
    /[零〇一二三四五六七八九十百千万亿两半几数]+(?:件|盒|套|份|箱|包|捆|台|个|瓶|袋|条|天|位|杯|吨|张|只|斤|公斤|千克|kg(?![a-z])|公里|小时|分钟|平方米|立方米)/iu.test(
      qualifiers
    )
  ) {
    return 'manual_review'
  }
  if (
    /(?:另(?:计|付|收|算|议)|余款|尾款|到付|邮资|快递费|配送费|加急费|安装费|上楼费|手续费|包装费|服务费|税费|运费|差价|首付|首款|分批|分次|押金|保证金|意向金|诚意金|预付|预售|订金|按件|每件|美元|欧元|日元|港币|港元|美金|英镑|外币|新加坡元|新西兰元|泰铢|USD|JPY|EUR|GBP|HKD|CAD|AUD|SGD|NZD|THB|USDT)/iu.test(
      qualifiers
    )
  ) {
    return 'manual_review'
  }
  if (/[零〇一二三四五六七八九十百千万亿两半几数]+(?:[千百十万亿])(?:元|圆|块)/u.test(value)) return 'manual_review'
  const figures = value.match(/[0-9]+(?:,[0-9]+)*(?:[.][0-9]+)?/gu)
  if (figures?.length !== 1) return 'manual_review'
  const number = figures[0]
  const index = value.indexOf(number)
  const before = value.slice(0, index).trimEnd()
  const after = value.slice(index + number.length).trimStart()
  if (/[.,]$/u.test(before) || /^[.,][0-9]/u.test(after)) return 'manual_review'
  const prefix = /(?:人民币|¥)$/u.test(before)
  const suffix = /^(万)?(?:元|块|圆)(?![万亿每])/u.exec(after)
  // A quantity can precede or follow the amount, even when only one digit string is present.
  const tail = stripComparisonFormatting(after.slice(suffix?.[0].length ?? 0)).replace(/\s+/gu, '')
  const unitBefore =
    /一\s*(?!共|口价)(?:平方[米尺]|立方米|公斤|千克|公里|小时|分钟|个月|\p{Script=Han})\s*(?:人民币|¥)?$/u.test(
      stripComparisonFormatting(before).replace(/\s+/gu, '')
    )
  if (unitBefore || /^(?:钱|人民币)?(?:[/⁄∕]|一(?!口价)\p{Script=Han})/u.test(tail)) {
    return 'manual_review'
  }
  if (!suffix && (!prefix || (after && !/^[,。!？?;；、)）]/u.test(after)))) return 'manual_review'
  const quote = number + (suffix?.[1] ?? '')
  const result =
    side === 'buy' ? reviewQuote({ side, quote, maxPrice: limit }) : reviewQuote({ side, quote, floorPrice: limit })
  if (result.reason === 'above_max' || result.reason === 'below_floor') return result.reason
  return result.status === 'within_limit' ? 'amount_in_range' : 'manual_review'
}
