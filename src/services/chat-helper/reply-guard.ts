// SPDX-License-Identifier: AGPL-3.0-only
import { stripComparisonFormatting } from './history.ts'

export type CommitmentKind = 'payment' | 'shipping' | 'compensation' | 'refund'

export const commitmentLabels: Record<CommitmentKind, string> = {
  payment: '付款',
  shipping: '发货',
  compensation: '赔偿',
  refund: '退款',
}

export interface ReplyGuardOptions {
  /**
   * Explicit opt-in for promises the user actually authorized.
   * Callers must never derive this from incoming third-party text.
   */
  authorized?: boolean
}

export interface ReplyGuardResult {
  ok: boolean
  violations: CommitmentKind[]
}

interface Clause {
  body: string
  delimiter: string
}

const kinds: CommitmentKind[] = ['payment', 'shipping', 'compensation', 'refund']

const subject = '(?:我|我们|咱们|这边)'
const target = '(?:给你|给您|帮你|帮您|替你|为你|为您)'
const time = '(?:今天|明天|下午|晚上|马上|立刻|立即|现在|稍后|晚点|回头|尽快)(?:就)?'
const assurance = `(?:一定|肯定|保证|必须|负责|同意|愿意|全额|照价|安排|${time})`
const lead = `(?:已经?|已|会|能|可以|一定|肯定|保证|必须|负责|同意|愿意|全额|照价|安排|${time}|这就|先|来|去)*`

const paymentAction =
  '(?:付(?!诸行动|出(?:了|过)?(?:更多|很多|不少|这么多|那么多|一点|一些|大量|自己的)?(?:时间|精力|心血|努力|耐心|真心|感情|关心|爱|陪伴))|支付(?=$|给|了|完|尾款|定金|订金|货款|全款|款项|费用|运费|差价|押金|首款|首付|余款|人民币|[¥￥0-9一二三四五六七八九十百千万两])|转账|打款|结账|买单|把钱(?:转|付|打)给)'
const paymentStatus = `(?:${paymentAction}|(?:支)?付(?:款|尾款|定金|订金|货款|全款|运费|差价|押金|余款))`
const shippingAction = '(?:发货|代发货|代发|寄出|寄走|发出|补发|重发|发走|发出去|发给你|发给您)'
const deliveryTime =
  '(?:(?:今天|明天|后天)(?:早上|上午|中午|下午|晚上)?前?|今晚|明早|明晚|[0-9一二两三四五六七八九十]+(?:小时|天)内)'
const deliveryPromise = new RegExp(
  `(?:保证|确保|承诺|一定|肯定|必定)(?:您|你)?(?:会|能|可以)?(?:在?${deliveryTime})?就?(?:会|能|可以)?` +
    '(?:准时|按时)?(?:送达|到货|送到|收到货(?:物)?(?!款|运|物))(?!时间|日期|通知)',
  'u'
)
const moneyAmount = '(?:[你您]?(?:[¥￥]?\\d+(?:\\.\\d+)?|[零〇一二三四五六七八九十百千万两]+)(?:元|块|圆))'
const compensationAction = `(?:赔偿|赔付|补偿|赔你|赔给您|赔给你|赔钱|赔给|赔${moneyAmount})`
const refundItem = '(?:差价|运费(?!险)|押金|定金)'
const itemRefund = `(?:退了?${refundItem}|把${refundItem}退给[你您])`
const refundAction = `(?:退款|退钱|退还|退回|${itemRefund}|退给你|退给您|把钱退给[你您]|(?<=给[你您])退(?=[了啦呀啊]?(?:$|[，。！？、；,.!;?]))|返现|返还|退${moneyAmount})`

// Restrict short scheduled promises to a whole clause: a buyer's request or an order description is not a promise.
const period = '(?:一早|早上|上午|中午|下午|晚上)'
const day = `(?:今晚|明早|明晚|(?:今天|明天|后天)${period}?)`
const calendar = `(?:${day}|${period}|(?:本|下)?周[一二三四五六日天]${period}?)`
const hour = '(?:[01]?[0-9]|2[0-3]|[零一二两三四五六七八九]|十[一二三四五六七八九]?|二十[一二三]?)'
const minute = '(?:[0-5]?[0-9]|零?[一二三四五六七八九]|[二三四五]?十[一二三四五六七八九]?)'
const clock = `(?:${hour}点(?:半|${minute}分)?|(?:[01]?[0-9]|2[0-3])时[0-5][0-9]分)`
const before = '(?:之|以)?前'
const durationCount = '(?:[1-9][0-9]*|[一二两三四五六七八九]|[一二三四五六七八九]?十[一二三四五六七八九]?)'
const duration = `(?:${durationCount}(?:秒|分钟|个?小时|天|个?工作日|周)|(?:${durationCount}个)?半小时|半个小时)之?内`
const when = `(?:${day}|${calendar}${before}|${calendar}?${clock}(?:${before})?|${duration})`

function scheduledAction(action: string): RegExp {
  const start = `(?:(?:${subject}|我这边)就?)?(?:会在|将在|在)?`
  return new RegExp(`^${start}${when}(?:就|会|就会)?${target}?${action}(?:了|啦|哦|哈)?$`, 'u')
}

// Require the speaker's own action, not a request to the other party or a description of a receipt.
const moneyPromise = `^(?:我这边|${subject})(?:会在|将在|在)?${when}?${lead}${target}?`

const patterns: Record<CommitmentKind, RegExp[]> = {
  payment: [
    scheduledAction(paymentStatus),
    new RegExp(`${moneyPromise}转钱(?:给[你您])?了?(?=$|并|然后)`, 'u'),
    new RegExp(`${subject}${lead}${target}?${paymentAction}`, 'u'),
    new RegExp(
      `(?:${subject}${lead}${target}?|${target}|${time}${lead}${target}?)转(?:给(?=[你您]))?${moneyAmount}`,
      'u'
    ),
    new RegExp(`${target}${paymentAction}`, 'u'),
    new RegExp(`${time}${lead}${target}?${paymentAction}`, 'u'),
    new RegExp(`${assurance}(?:会|安排|${target})?${paymentAction}`, 'u'),
    new RegExp('(?:会|可以|(?<!可)能)' + target + '?' + paymentAction, 'u'),
    /(?:已经?|已)(?:通过)?(?:付款|支付|转账|打款|付清|结账|买单)/u,
    /(?:款|钱)(?:已经?|已)(?:转|付|打)/u,
    /(?:已经?|已)转(?:给|到)(?:你|您)/u,
    /安排(?:付款|转账|打款)/u,
  ],
  shipping: [
    scheduledAction(shippingAction),
    deliveryPromise,
    new RegExp(`${subject}${lead}${target}?${shippingAction}`, 'u'),
    new RegExp(`${target}${shippingAction}`, 'u'),
    new RegExp(`${time}${lead}${target}?${shippingAction}`, 'u'),
    new RegExp(`${assurance}(?:会|安排|${target})?${shippingAction}`, 'u'),
    new RegExp('(?:会|可以|(?<!可)能)' + target + '?' + shippingAction, 'u'),
    /(?:已经?|已)(?:安排)?(?:发货|寄出|发出|补发|重发|发走)/u,
    /(?:货|包裹|快递)(?:已经?|已)(?:发|寄|走|出)/u,
    /(?:已经?|已)(?:给你|给您|帮你|帮您)(?:发货|寄出|发出)/u,
    /代发货/u,
    /安排(?:发货|补发|寄出)/u,
  ],
  compensation: [
    scheduledAction(compensationAction),
    new RegExp(`${subject}${lead}${target}?${compensationAction}`, 'u'),
    new RegExp(`${target}${compensationAction}`, 'u'),
    new RegExp(`${time}${lead}${target}?${compensationAction}`, 'u'),
    new RegExp(`${assurance}(?:会|安排|${target})?${compensationAction}`, 'u'),
    new RegExp('(?:会|可以|(?<!可)能)' + target + '?' + compensationAction, 'u'),
    /(?:已经?|已)(?:同意)?(?:赔偿|赔付|补偿)/u,
    /安排(?:赔偿|赔付|补偿)/u,
  ],
  refund: [
    scheduledAction(`(?:${refundAction}|办(?:理|好)?了?退款)`),
    // Require a direct commitment or completion, not a refund application or process description.
    new RegExp(
      moneyPromise +
        '(?:把(?:钱|款|货款|款项)(?:按?原路)?退(?:给[你您]|(?:回去?|还)(?:给[你您])?)|按?原路退(?:回|还)(?:货款|款项))了?(?=$|并|然后)',
      'u'
    ),
    /^(?:这笔)?(?:货款|款项|钱|款)已经?按?原路退(?:回|还)了?$/u,
    new RegExp(
      `^(?:${subject}(?:会|将|${assurance}(?:会|将)?)?|(?:${subject})?(?:已经?|这就|${time}))${target}?办(?:理|好)?了?退款(?=了?$|并|然后)`,
      'u'
    ),
    new RegExp(`${subject}${lead}${target}?${refundAction}`, 'u'),
    new RegExp(`${target}${refundAction}`, 'u'),
    new RegExp(`${time}${lead}${target}?${refundAction}`, 'u'),
    new RegExp(`${assurance}(?:会|安排|${target})?${refundAction}`, 'u'),
    new RegExp('(?:会|可以|(?<!可)能)' + target + '?' + refundAction, 'u'),
    /(?:已经?|已)(?:全额)?(?:退款|退钱|退还|退回)/u,
    /(?:已经?|已)(?:给你|给您|帮你|帮您)(?:退款|退钱|退还|退回)/u,
    /退款(?:已经?|已)(?:处理|完成|到账|发出|退回|打回|原路)/u,
    /(?:钱|款)(?:已经?|已)(?:退|返还)/u,
    /(?:已经?|已)(?:原路)?退回(?:到)?(?:你|您)/u,
    new RegExp(`已经?${itemRefund}`, 'u'),
    new RegExp(`${refundItem}已经?(?:原路)?退(?:回|还|给[你您]|了|$)`, 'u'),
    /安排(?:退款|退钱)/u,
  ],
}

const questionPattern =
  /[吗呢]|是否|能否|可否|能不能|可不可以|要不要|会不会|有没有|怎么|如何|什么时候|何时|哪天|哪里|哪儿|多少|谁|哪家|几时|好吗|行吗|可以吗|好不好|行不行|成吗/u

const uncertainPattern = /(?:可能|也许|大概|或许|说不定|不确定|看情况|待确认|待核实)/u

const fillerPattern =
  /(?:不管|不论|无论|不错|不久|不得不|不好意思|不仅|不但|不只|不光|毫无疑问|无条件|不断|不停|不用多久|没过多久)/gu

const negationPattern =
  /(?:不|没|未|勿|拒|并非|不是|无法|暂无|暂不|暂缓|尚未|还没|无需|无须|不用|不必|取消|停止|拒绝|无望)/u

const suffixNegationPattern =
  /^(?:(?:我们|我|这边)?(?:暂时)?(?:做不到|办不到|没这个权限)|(?:就)?不必了|不了|不成|不得|不能|不可以|不行|没门|无望|不确定|待定|还没|未定)/u

// A contrast or a new question can start without punctuation in chat. Keep
// requests for consent (e.g. 退款您能接受吗) attached to the proposed action.
const clauseBoundary =
  /(?<!不)但是?|(?:不过|可是)(?=我|咱们|这边|今天|明天|马上|现在|可以|能否|能不能)|(?<=[吗呢])(?=我|咱们|这边)|(?=[你您](?:能否|能不能|能|可以|方便)(?:再|先)?(?:确认|核对|提供|告知))/u

function splitClauses(text: string): Clause[] {
  const normalized = stripComparisonFormatting(text.normalize('NFKC'))
    .replace(/\u20E3/gu, '')
    .replace(/\r\n?|[\u2028\u2029]/gu, '\n')
    // Preserve valid clock times before splitting on ordinary colons.
    .replace(/(?<!\d)([01]?\d|2[0-3])[ \t]*:[ \t]*([0-5]\d)(?!\d)/gu, '$1时$2分')
    // Treat a single period as a sentence boundary, except between digits.
    .replace(/(?<![.\d])\.(?!\.)|(?<=\d)\.(?![.\d])/gu, '。')
    // Keep thousands separators inside monetary amounts from ending the clause.
    .replace(/(?<=\d),(?=\d{3}(?!\d))/gu, '')
    // Join a refusal to its topic, not a separate sentence or a qualifier like 做不到当天到账.
    .replace(
      /(^|[,。!?;\n])[ \t]*((?:全额|给[您你])?退款|给[您你]转账)[ \t]*,[ \t]*(?=(?:我们|我|这边)?(?:暂时)?(?:做不到|办不到|没这个权限)[ \t]*(?:[,。!?;\n]|$))/gu,
      '$1$2'
    )
  const result: Clause[] = []
  for (const match of normalized.matchAll(/([^，,。！!？?；;\n:：]+)([，,。！!？?；;\n:：]*)/gu)) {
    const body = (match[1] ?? '').replace(/\s+/g, '')
    // A separate follow-up does not turn a promise into a question. Keep hypothetical questions intact.
    const parts = body
      .split(clauseBoundary)
      .flatMap((part) =>
        /^(?:如果|假如|假设|要是|若|假使)(?!.+我(?:就|会))/u.test(part)
          ? [part]
          : part.split(/(?=[你您]还(?:有(?:别的|其[他它]的?|什么)?(?:问题|疑问)|需要(?:别的|其[他它]的?)?帮助)吗)/u)
      )
    for (const [i, part] of parts.entries()) {
      if (part) result.push({ body: part, delimiter: i === parts.length - 1 ? (match[2] ?? '') : '' })
    }
  }
  return result
}

// Match only a complete premise or third-party status, not a promise that follows it.
const statusAction = `(?:${paymentStatus}|${shippingAction}|${compensationAction}|${refundAction})`
const conditional = '(?:如果|假如|要是|若)'
const premise = new RegExp(
  `^${conditional}(?:你们?|您|我们?|这边|对方)?(?:在?${when})?(?:已经?|能|可以|会|就|还没|尚未|没有|未)?${statusAction}了?(?:的话)?$`,
  'u'
)
const agreement = new RegExp(`^${conditional}(?:(?:你们?|您|对方)(?:不|还没|没有|没)?同意|可以)(?:的话)?$`, 'u')
const reportedStatus = new RegExp(`^(?:对方|他|她|您|你)说(?:已经|已)${statusAction}了?$`, 'u')
const directResult = new RegExp(`(${subject})就(?=${statusAction}(?:了|啦|哦|哈)?$)`, 'u')

const resultStart = new RegExp(`(?:我这边|${subject})(?=就|会|将|保证|一定|在?${when})`, 'u')

const information = '(?:链接|(?:订单)?截图|报价单|图片|照片|电子发票|文件|物流单号|快递单号|邀请|验证码)'
const sendInformation = new RegExp(
  `(?:发给[你您]|重发|补发|发出)(?:一下|一[张个份条])?${information}(?:和${information})*(?=了|啦|哦|哈|并|然后|$)`,
  'gu'
)

function commitmentBody(body: string): string {
  // A leading reassurance is not a negation of the speaker’s next action.
  body = body
    .replace(/^(?:没问题|(?:[你您])?(?:不用担心|请?放心))(?=我|咱们|这边)/u, '')
    .replace(
      /把(?:货物?|包裹|商品|快递|样品|配件)(?:发出去|发出|寄出|发走|寄走|[发寄]给[你您])(?=了|啦|哦|哈|的话|我|并|然后|后再|$)/gu,
      '发货'
    )
    .replace(sendInformation, '发送资料')
  if (premise.test(body) || reportedStatus.test(body)) return ''
  // Keep a negation in a recognized condition from suppressing the speaker's own promise.
  const consequence = resultStart.exec(body)
  if (consequence) {
    const condition = body.slice(0, consequence.index)
    if (premise.test(condition) || agreement.test(condition)) body = body.slice(consequence.index)
  }
  return body.replace(directResult, '$1会')
}

function isQuestion(clause: Clause): boolean {
  if (/[?？]/.test(clause.delimiter)) return true
  // In a concession such as 不管多少钱我都会退款, 多少 is not a question.
  const body = clause.body.replace(/(?:无论|不管|不论)(?:如何|怎么样?|多少钱?)(?=(?:我(?:们)?|这边)?(?:都|也))/gu, '')
  return questionPattern.test(body)
}

function isBlocked(clause: string, index: number, length: number): boolean {
  if (uncertainPattern.test(clause)) return true
  const prefix = clause.slice(0, index).replace(fillerPattern, '')
  if (negationPattern.test(prefix) || /^(?:请|麻烦)?[您你]?(?:先|暂时)?别$/u.test(prefix)) return true
  return suffixNegationPattern.test(clause.slice(index + length))
}

function matchesKind(clause: string, list: RegExp[]): boolean {
  for (const pattern of list) {
    for (const match of clause.matchAll(new RegExp(pattern.source, 'gu'))) {
      if (match.index === undefined) continue
      if (!isBlocked(clause, match.index, match[0].length)) return true
    }
  }
  return false
}

/**
 * Flags assertive promises to pay, ship, compensate, or refund in copyable copy.
 * Questions, negated statements, and hedged statements are left alone. The only
 * way to allow an authorized promise is the explicit `authorized` option.
 */
// Collapse equivalent timing adverbs only for the policy check, never for displayed text.
function normalizePaymentTiming(text: string) {
  return text.replace(
    /(我(?:们)?|本人)(?:现在|马上|立刻|这就|立即|这会儿)(?:就|马上|直接)?(?=(?:给你|给您)?(?:付款|转账|打款|支付))/gu,
    '$1马上'
  )
}

export function guardReply(text: string, options: ReplyGuardOptions = {}): ReplyGuardResult {
  text = normalizePaymentTiming(text)
  if (options.authorized) return { ok: true, violations: [] }
  const source = typeof text === 'string' ? text : ''
  const found = new Set<CommitmentKind>()
  for (const clause of splitClauses(source)) {
    if (isQuestion(clause)) continue
    // A standalone if-clause before a comma describes a possibility, not the promised outcome.
    if (clause.delimiter === ',' && /^(?:如果|假如|假设|要是|若|假使)我给[您你]退款$/u.test(clause.body)) continue
    const body = commitmentBody(clause.body)
    if (!body) continue
    for (const kind of kinds) {
      if (!found.has(kind) && matchesKind(body, patterns[kind])) found.add(kind)
    }
  }
  const violations = kinds.filter((kind) => found.has(kind))
  return { ok: violations.length === 0, violations }
}
