// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import { reviewDraftPrice } from './transaction.ts'
import test from 'node:test'
import { detectTradeSide, parseAmount, reviewQuote, toModelQuoteContext } from './transaction.ts'

function units(raw: string | number): bigint {
  const result = parseAmount(raw)
  assert.equal(result.ok, true, `expected valid amount: ${String(raw)}`)
  if (!result.ok) throw new Error('unreachable')
  return result.amount.units
}

test('parses exact decimal amounts with 万, commas, and full-width forms', () => {
  assert.equal(units('1.2万'), 12_000_000_000n)
  assert.equal(units('1.5万元'), 15_000_000_000n)
  assert.equal(units('12,000'), 12_000_000_000n)
  assert.equal(units('1,200.50元'), 1_200_500_000n)
  assert.equal(units('１，２００．５０'), 1_200_500_000n)
  assert.equal(units('￥１２，０００'), 12_000_000_000n)
  assert.equal(units('1000块'), 1_000_000_000n)
  assert.equal(units('0.000001万'), 10_000n)
  assert.equal(units('99999999999999999999'), 99_999_999_999_999_999_999_000_000n)
  const parsed = parseAmount('1.500万')
  assert.equal(parsed.ok && parsed.amount.normalized, '15000')
})

test('rejects invalid, negative, and over-precise amounts', () => {
  assert.deepEqual(parseAmount(''), { ok: false, reason: 'empty' })
  assert.deepEqual(parseAmount('  '), { ok: false, reason: 'empty' })
  assert.deepEqual(parseAmount('-1000'), { ok: false, reason: 'negative' })
  assert.deepEqual(parseAmount('－１０００'), { ok: false, reason: 'negative' })
  assert.deepEqual(parseAmount('1000左右'), { ok: false, reason: 'invalid' })
  assert.deepEqual(parseAmount('1000-1200'), { ok: false, reason: 'invalid' })
  assert.deepEqual(parseAmount('1,20'), { ok: false, reason: 'invalid' })
  assert.deepEqual(parseAmount('1万2'), { ok: false, reason: 'invalid' })
  assert.deepEqual(parseAmount('abc'), { ok: false, reason: 'invalid' })
  assert.deepEqual(parseAmount('0.0000001'), { ok: false, reason: 'too_precise' })
  assert.deepEqual(parseAmount(Number.POSITIVE_INFINITY), { ok: false, reason: 'invalid' })
})

test('buy quotes must not exceed the max price and sell quotes must not go below the floor', () => {
  const buyMax = { side: 'buy' as const, maxPrice: '1.2万' }
  assert.equal(reviewQuote({ ...buyMax, quote: '12,000' }).status, 'within_limit')
  assert.equal(reviewQuote({ ...buyMax, quote: '12000.000001' }).reason, 'above_max')
  assert.equal(reviewQuote({ ...buyMax, quote: '11,999.99' }).withinLimit, true)
  const sellFloor = { side: 'sell' as const, floorPrice: '8,000' }
  assert.equal(reviewQuote({ ...sellFloor, quote: '8000' }).withinLimit, true)
  assert.equal(reviewQuote({ ...sellFloor, quote: '7,999.99' }).reason, 'below_floor')
  assert.equal(reviewQuote({ ...sellFloor, quote: '８，０００' }).status, 'within_limit')
  assert.equal(reviewQuote({ ...sellFloor, quote: '1万' }).status, 'within_limit')
})

test('does not infer a limit when the user did not set one', () => {
  assert.deepEqual(reviewQuote({ side: 'buy', quote: '5000' }), {
    status: 'no_limit',
    reason: 'no_limit',
    withinLimit: false,
    manualReview: false,
    canSend: true,
  })
  assert.equal(reviewQuote({ side: 'sell', quote: '5000', floorPrice: '   ' }).status, 'no_limit')
  // A limit for the opposite side is not applied.
  assert.equal(reviewQuote({ side: 'buy', quote: '5000', floorPrice: '9000' }).status, 'no_limit')
  assert.equal(reviewQuote({ side: 'sell', quote: '5000', maxPrice: '4000' }).status, 'no_limit')
})

test('asks for manual review when side, quote, or configured limit is uncertain', () => {
  assert.deepEqual(reviewQuote({ side: 'unknown', quote: '1000', maxPrice: '2000' }), {
    status: 'manual_review',
    reason: 'side_unknown',
    withinLimit: false,
    manualReview: true,
    canSend: false,
  })
  assert.equal(reviewQuote({ side: 'buy', quote: '1000左右', maxPrice: '2000' }).reason, 'quote_invalid')
  assert.equal(reviewQuote({ side: 'buy', quote: '1000', maxPrice: '两千' }).reason, 'limit_invalid')
  assert.equal(reviewQuote({ side: 'sell', quote: '面议', floorPrice: '8000' }).manualReview, true)
})

test('side detection only trusts explicit first-person statements', () => {
  assert.equal(detectTradeSide('我是买家，最高1.2万'), 'buy')
  assert.equal(detectTradeSide('我是买入，预算1万'), 'buy')
  assert.equal(detectTradeSide('我是个人卖家，保底8000'), 'sell')
  assert.equal(detectTradeSide('我是卖出'), 'sell')
  assert.equal(detectTradeSide('我这边是卖方，保底8000'), 'sell')
  assert.equal(detectTradeSide('对方是买家，我是卖家'), 'sell')
  assert.equal(detectTradeSide('对方说他是买家'), 'unknown')
  assert.equal(detectTradeSide('我是买家还是卖家？'), 'unknown')
  assert.equal(detectTradeSide('我可以买也可以卖'), 'unknown')
  assert.equal(detectTradeSide('帮我看看这个报价'), 'unknown')
})

test('model-facing context never exposes private limit amounts', () => {
  const floor = '8888.88'
  const review = reviewQuote({ side: 'sell', quote: '9000', floorPrice: floor })
  const context = toModelQuoteContext(review)
  assert.deepEqual(context, { status: 'within_limit', reason: 'within_limit' })
  const serialized = JSON.stringify(context) + JSON.stringify(review)
  assert.equal(serialized.includes('8888'), false)
  assert.equal(serialized.includes('9000'), false)
})

test('数量报价、优惠金额和价格边界不作为成交总价提示买卖双方', () => {
  for (const text of [
    '两条80元',
    '80元两条',
    '两天80元',
    '80元一kg',
    '一kg80元',
    '两KG 80元',
    '可以给您优惠1000元',
    '立减1000元',
    '1000元优惠券',
    '优惠券100元',
    '优惠券面值100元',
    '这张券的面值是100元',
    '优惠券：１００元',
    '可抵扣100元',
    '80元打底',
    '80元最低',
  ]) {
    assert.equal(reviewDraftPrice(text, 'buy', '100'), 'manual_review', text)
    assert.equal(reviewDraftPrice(text, 'sell', '1500'), 'manual_review', text)
  }
  assert.equal(reviewDraftPrice('折后总价100元', 'buy', '90'), 'above_max')
  assert.equal(reviewDraftPrice('折后成交价为100元', 'sell', '110'), 'below_floor')
  assert.equal(reviewDraftPrice('折后价：１００元', 'buy', '100'), 'amount_in_range')
  assert.equal(reviewDraftPrice('打八折后总价100元', 'buy', '90'), 'manual_review')
  assert.equal(reviewDraftPrice('折后总价100元起', 'sell', '110'), 'manual_review')
  assert.equal(reviewDraftPrice('优惠价1000元', 'buy', '100'), 'above_max')
  assert.equal(reviewDraftPrice('优惠价1000元', 'sell', '1500'), 'below_floor')
  assert.equal(reviewDraftPrice('用优惠券后100元', 'buy', '90'), 'above_max')
  assert.equal(reviewDraftPrice('这张优惠券售价100元', 'sell', '110'), 'below_floor')
  assert.equal(reviewDraftPrice('抵扣后100元', 'sell', '110'), 'below_floor')
})

test('only one explicit yuan total can receive a local amount comparison', () => {
  assert.equal(reviewDraftPrice('报价１２，０００元。', 'buy', '11999'), 'above_max')
  assert.equal(reviewDraftPrice('价格是1.2万元。', 'sell', '12001'), 'below_floor')
  assert.equal(reviewDraftPrice('合计¥99.90。', 'buy', '99.9'), 'amount_in_range')
  assert.equal(reviewDraftPrice('报价80元', 'sell', ''), 'inactive')
  assert.equal(reviewDraftPrice('报价80元', '', '90'), 'inactive')
  assert.equal(reviewDraftPrice('', 'buy', '99'), 'inactive')
  for (const draft of [
    '80至90元',
    '大概80元',
    '80元另加运费',
    '定金80元',
    '80美元',
    '新加坡元80元',
    '报价80元（新西兰元）',
    '报价80元（币种：泰铢）',
    'SGD 80元',
    '报价80元（nzd）',
    'THB 80元',
    '两百元',
    '80元/件',
    '报价80',
    '¥1.2万',
    '报价80元，数量2件',
    '报价80元，另外贰拾元',
    '报价80元（大写：捌拾伍元整）',
    '总价80元伍角',
  ]) {
    assert.equal(reviewDraftPrice(draft, 'buy', '90'), 'manual_review', draft)
  }
})

test('accepts common yuan suffixes in either field without accepting duplicate units', () => {
  for (const amount of ['80元人民币', '80圆整', '80块整']) {
    assert.equal(reviewQuote({ side: 'buy', quote: amount, maxPrice: '80' }).status, 'within_limit', amount)
    assert.equal(reviewQuote({ side: 'sell', quote: '79', floorPrice: amount }).reason, 'below_floor', amount)
  }
  for (const amount of ['80元元', '80美元', '80元整整']) assert.equal(parseAmount(amount).ok, false, amount)
})

test('compares a total, not a price bound or approximation', () => {
  for (const draft of [
    '报价80元上下',
    '报价80元以内',
    '报价80元出头',
    '价格80元不等',
    '报价80元封顶',
    '预算不高于80元',
    '价格不低于人民币80元',
    '预算低于 ¥80',
    '总价高于80元',
    '报价80元 人民币 以内',
    '80块钱上下',
    '最高80元',
    '最低80元',
    '封顶80元',
    '保底80元',
    '底价80元',
    '上限为人民币80元',
    '下限：￥８０',
    '预算最高报价是80元',
  ]) {
    assert.equal(reviewDraftPrice(draft, 'buy', '100'), 'manual_review', draft)
    assert.equal(reviewDraftPrice(draft, 'sell', '90'), 'manual_review', draft)
  }
  assert.equal(reviewDraftPrice('报价80元，上下班都能取', 'buy', '100'), 'amount_in_range')
  assert.equal(reviewDraftPrice('总价80元，陆续发出', 'buy', '100'), 'amount_in_range')
  assert.equal(reviewDraftPrice('总价80元，最高楼层可送达', 'buy', '100'), 'amount_in_range')
  assert.equal(reviewDraftPrice('总价80元，明天见', 'sell', '90'), 'below_floor')
})

test('split payments and per-person amounts are not single totals', () => {
  for (const draft of [
    '分两笔，各80元',
    '分笔支付80元',
    '首笔80元',
    '首期80元',
    '第二期80元',
    '第一期款80元',
    '首期支付80元',
    '首笔付款80元',
    '第二期付80元',
    '第一笔支付80元',
    '最后一期支付80元',
    '分两次付80元',
    '两笔各80元',
    '双方各付80元',
    '甲乙各自支付人民币80',
    '分 三 笔结算，单笔80元',
    '两人各 ８０ 元',
    '先付80元，剩下的到货再说',
    '先转人民币80元',
    '保证金80元',
    '意向金80元',
  ]) {
    assert.equal(reviewDraftPrice(draft, 'buy', '100'), 'manual_review', draft)
    assert.equal(reviewDraftPrice(draft, 'sell', '100'), 'manual_review', draft)
  }
  assert.equal(reviewDraftPrice('各位，合计80元', 'buy', '100'), 'amount_in_range')
  assert.equal(reviewDraftPrice('这笔报价80元', 'sell', '100'), 'below_floor')
  assert.equal(reviewDraftPrice('一笔付清80元', 'buy', '70'), 'above_max')
  assert.equal(reviewDraftPrice('一次性付款80元', 'sell', '90'), 'below_floor')
})

test('fees, unit prices and different currencies must not receive a total-price verdict', () => {
  const ambiguous = [
    '退款80元，另付二十元',
    '¥12,34元',
    '报价1万2千元',
    '报价人民币80元/套',
    '报价80元至100元',
    '价格80元左右',
    '单价80元',
    'USD 80元',
    '预算80元，另外三万元',
    '这是80元，每件另付',
    '￥.99元',
    '先付80元，余款另议',
    '80块钱/件',
    '80元钱 / 小时',
    '报价80元人民币／公斤',
    '80元\u200B/人',
    '80元\u2800/人',
    '不高\u0000于80元',
    '80元，运\u2800费自理',
    '80元⁄件',
    '80元∕袋',
    '−80元',
    '报价80元台币',
    '80元 / 件',
    '一共80元，另收包装费',
    '80元人民币，邮费另算',
    '80元一件',
    '报价80元一盒，共两盒',
    '80元 一 捆',
    '一盒80元，共两盒',
    '一公斤80元',
    '一小时80元',
    '一分钟80元',
    '一公里80元',
    '一平方米80元',
    '一个月80元',
    '一公斤 ¥80',
    '一公\u200B斤 ¥80',
    '一公\u2800斤 ¥80',
    '80元五角可以吗？',
    '报价80块钱五毛',
    '80块五可以吗？',
    '80元零五分',
    '80元 五 角',
    '80元，邮 费 自理',
    '80元，另 加 费 用',
    '80元，运\u200B费自理',
    '80元，快递到\u2060付',
    '80元，快递到付',
    '80元，邮资自理',
    '80元，快递费自理',
    '80元，配送费自理',
    '80元，到 付',
    '一 公 斤 80元',
    '报价80元，数量两件',
    '两件80元',
    '80元两件',
    '半公斤80元',
    '80元三盒',
    '8 0元',
  ]
  for (const draft of ambiguous) {
    assert.equal(reviewDraftPrice(draft, 'buy', '100'), 'manual_review', draft)
    assert.equal(reviewDraftPrice(draft, 'sell', '100'), 'manual_review', draft)
  }
  assert.equal(reviewDraftPrice('报价0.8万元', 'sell', '9000'), 'below_floor')
  assert.equal(reviewDraftPrice('价格是1.2万元。', 'buy', '12000'), 'amount_in_range')
  assert.equal(reviewDraftPrice('80元整，五点来取', 'buy', '80'), 'amount_in_range')
  assert.equal(reviewDraftPrice('80.50元', 'buy', '80'), 'above_max')
  assert.equal(reviewDraftPrice('总价80元人民币', 'sell', '90'), 'below_floor')
  assert.equal(reviewDraftPrice('一共80块钱，包邮', 'buy', '90'), 'amount_in_range')
  assert.equal(reviewDraftPrice('80元包邮', 'buy', '90'), 'amount_in_range')
  for (const draft of ['一共80元', '一口价80元', '统一报价80元', '80元一口价', '总价80元，可以吗？']) {
    assert.equal(reviewDraftPrice(draft, 'buy', '90'), 'amount_in_range', draft)
    assert.equal(reviewDraftPrice(draft, 'sell', '100'), 'below_floor', draft)
  }
})
