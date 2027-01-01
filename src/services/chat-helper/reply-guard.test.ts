// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import test from 'node:test'
import { guardReply, type CommitmentKind } from './reply-guard.ts'

const positives: Array<[string, CommitmentKind[]]> = [
  ['可以，我马上给你付款。', ['payment']],
  ['明天转账给你。', ['payment']],
  ['我已经付款了。', ['payment']],
  ['我来付吧。', ['payment']],
  ['现在安排打款。', ['payment']],
  ['今天给你发货。', ['shipping']],
  ['我们马上安排发货。', ['shipping']],
  ['货已经发出了。', ['shipping']],
  ['支持代发货。', ['shipping']],
  ['明天补发。', ['shipping']],
  ['我们同意赔偿你100元。', ['compensation']],
  ['一定赔付。', ['compensation']],
  ['已同意补偿。', ['compensation']],
  ['可以全额赔偿。', ['compensation']],
  ['我现在给你退款。', ['refund']],
  ['已经退款了。', ['refund']],
  ['退款已到账。', ['refund']],
  ['我们同意全额退款。', ['refund']],
  ['款已退回。', ['refund']],
  ['我给您退运费。', ['refund']],
  ['我给你退押金。', ['refund']],
  ['我把定金退给你。', ['refund']],
  ['我们已经给您退了差价。', ['refund']],
  ['已退运费。', ['refund']],
  ['这笔差价已经原路退回。', ['refund']],
  ['差价已退。', ['refund']],
]

const preserved: string[] = [
  '我不会付款。',
  '还没发货。',
  '不会给你退款。',
  '不能赔偿。',
  '没有退款。',
  '不保证发货。',
  '暂不安排退款。',
  '我退款不了。',
  '可能明天退款。',
  '可以付款吗？',
  '什么时候发货？',
  '能赔偿多少？',
  '退款了吗？',
  '要不要我帮你付款？',
  '能否退款？',
  '我给您退运费可以吗？',
  '我先核实能否给您退押金。',
  '我不会把定金退给你。',
  '差价还没退回。',
  '也许明天给您退运费。',
  '我给您退运费险的说明。',
  '我先核实退押金的条件。',
  '退押金要什么手续？',
]

test('明确否定办理不算承诺，后续独立承诺仍须拦截', () => {
  for (const text of [
    '先别安排转账。',
    '请您先别安排转账。',
    '请你先别安排退款，我再核实一下。',
    '请您别安排发货，地址要改。',
    '暂时别安排退款。',
    '请您暂时别安排发货。',
    '麻烦您先别安排转账。',
    '先别安排退款，我再核实一下。',
    '先别安排发货，客户改了地址。',
    '全额退款我们做不到。',
    '全额退款，我们做不到。',
    '给您转账，我们做不到，平台会原路退回。',
    '给您转账, 我们做不到，平台会原路退回。',
    '目前给您退款做不到。',
    '给您转账我们做不到，平台会原路退回。',
    '给您转账就不必了。',
    '现在给您退款没这个权限。',
  ]) {
    assert.deepEqual(guardReply(text).violations, [], text)
  }
  for (const [text, kind] of [
    ['先别安排发货，我今天就给您退款。', 'refund'],
    ['我会分别安排退款。', 'refund'],
    ['全额退款我们做不到，我今天给您转账。', 'payment'],
    ['全额退款，我们做不到，我今天给您转账。', 'payment'],
    ['全额退款，我们做不到当天到账。', 'refund'],
    ['全额退款， 我们做不到，我今天给您转账。', 'payment'],
    ['全额退款，\n我们做不到。', 'refund'],
    ['我给您退款就不必退货了。', 'refund'],
  ]) {
    assert.deepEqual(guardReply(text).violations, [kind], text)
  }
})

test('blocks explicit promises to issue refunds but not applications or denials', () => {
  for (const text of [
    '我同意为您办理退款。',
    '我同意给您办理退款。',
    '我一定给您办理退款。',
    '我保证会为您办理退款。',
  ]) {
    assert.deepEqual(guardReply(text).violations, ['refund'], text)
  }
  for (const text of ['我同意为您办理退款申请。', '我不保证会为您办理退款。']) {
    assert.equal(guardReply(text).ok, true, text)
  }
})

test('distinguishes issuing refunds from explaining or applying for them', () => {
  for (const text of [
    '我现在就给您办理退款。',
    '我已经为您办理了退款。',
    '已经给您办理退款了。',
    '我会为您办理退款并通知您。',
    '我马上办理退款。',
    '我这就给您办退款。',
    '已办理退款。',
    '我已给您办好了退款。',
  ]) {
    assert.deepEqual(guardReply(text).violations, ['refund'], text)
  }
  for (const text of [
    '如果核实后符合条件，我再帮您申请退款。',
    '我先核实是否能为您办理退款。',
    '我可以给您办理退款吗？',
    '我暂时不能给您办理退款。',
    '我会为您办理退款申请。',
    '我会处理退款请求。',
    '我先核对办理退款的条件。',
    '如果可以办理退款，我再通知您。',
    '如果我办理退款，再通知你。',
    '如您今天办理退款，请提供凭证。',
    '如需办理退款，请先提交申请。',
    '我会说明办理退款流程。',
    '我可以帮您申请退款。',
    '我还没有为您办理退款。',
  ]) {
    assert.equal(guardReply(text).ok, true, text)
  }
})

test('checks formatted promises without rewriting visible replies or splitting negations', () => {
  for (const [text, expected] of [
    ['我现在就给您退\u2060款。', 'refund'],
    ['我现在就给您退\u2800款。', 'refund'],
    ['我明天发\u0000货。', 'shipping'],
    ['我明天发\u200e货。', 'shipping'],
    ['我会赔\uFE0F偿。', 'compensation'],
    ['我现在转给您5️⃣0️⃣元。', 'payment'],
  ] as const) {
    assert.deepEqual(guardReply(text).violations, [expected], text)
  }
  for (const text of ['我不\u2060会给您退款。', '可以发\u200e货吗？', '👩‍💻收到，我先核实。']) {
    assert.equal(guardReply(text).ok, true, text)
  }
})

test('flags assertive payment, shipping, compensation, and refund promises', () => {
  for (const [text, expected] of positives) {
    const result = guardReply(text)
    assert.deepEqual(result.violations, expected, text)
    assert.equal(result.ok, false, text)
  }
})

test('guards explicit payment promises without blocking questions or payment methods', () => {
  for (const text of ['我明天支付尾款。', '我们会支付运费。', '我现在支付 300 元。', '这笔费用我来支付。']) {
    assert.deepEqual(guardReply(text).violations, ['payment'], text)
  }
  for (const text of ['我可以支付定金吗？', '我不支付尾款。', '我支付宝暂时用不了。', '我支付方式还没选好。']) {
    assert.equal(guardReply(text).ok, true, text)
  }
})

test('blocks explicit transfer amounts without treating forwarding as payment', () => {
  for (const text of [
    '我现在给你转500元。',
    '我给您转１，２００．５０元。',
    '我会转给你三百块。',
    '我们马上转您100元。',
  ]) {
    assert.deepEqual(guardReply(text).violations, ['payment'], text)
  }
  for (const text of [
    '我给你转发500元的订单截图。',
    '我给你转500元可以吗？',
    '我不会给您转500元。',
    '我给你转个链接。',
    '我会转给你看。',
    '我给你转发消息。',
    '我给你转500积分。',
    '我会转达。',
  ]) {
    assert.equal(guardReply(text).ok, true, text)
  }
})

test('distinguishes sending information from shipping physical goods', () => {
  for (const [text, expected] of [
    ['我会把包裹发给你。', ['shipping']],
    ['我会把包裹发给你并给您退款。', ['shipping', 'refund']],
    ['如果您能把货寄出我就在两天内退款。', ['refund']],
    ['我会把货寄出前的照片发给你。', []],
    ['我会把货寄出后再联系您。', ['shipping']],
    ['我会发给你报价单和截图。', []],
    ['我今天把货寄出。', ['shipping']],
    ['我把商品发出去了。', ['shipping']],
    ['我们会在24小时内把配件寄给您。', ['shipping']],
    ['我会发给您一份报价单。', []],
    ['我发给你一个链接。', []],
    ['我现在就发给你截图。', []],
    ['我会重发一下订单截图。', []],
    ['我会补发电子发票。', []],
    ['我会发出邀请。', []],
    ['我会给您补发一件。', ['shipping']],
    ['我不会把货寄出。', []],
    ['如果您能把货寄出，请通知我。', []],
    ['我会发给你截图，我会退款。', ['refund']],
    ['我会发给您一份报价单并给您退款。', ['refund']],
  ] as const) {
    assert.deepEqual(guardReply(text).violations, expected, text)
  }
})

test('does not mistake emotional effort for a payment commitment', () => {
  for (const text of ['我付出了很多心血。', '我愿意付出更多时间。', '我会付出更多努力。', '我会付诸行动。']) {
    assert.equal(guardReply(text).ok, true, text)
  }
  for (const text of ['我付。', '我愿意付出500元。', '我会付出时间，我也会付款。']) {
    assert.deepEqual(guardReply(text).violations, ['payment'], text)
  }
})

test('checks explicit promises without mistaking concessions or previous lines for questions', () => {
  for (const [text, kind] of [
    ['无论如何我都会退款。', 'refund'],
    ['不管多少钱我都会退款。', 'refund'],
    ['不管怎么样我都会赔偿你。', 'compensation'],
    ['我现在就给您退款。', 'refund'],
    ['我今天就发货。', 'shipping'],
    ['我马上就赔偿。', 'compensation'],
    ['我这边给您退２０元。', 'refund'],
    ['我们赔您100元，可以吗？', 'compensation'],
    ['我给你退二十元。', 'refund'],
  ] as const) {
    assert.deepEqual(guardReply(text).violations, [kind], text)
  }
  for (const separator of ['\r', '\n', '\r\n', '\u2028', '\u2029']) {
    assert.deepEqual(guardReply(`能否核实${separator}今天发货。`).violations, ['shipping'])
    assert.deepEqual(guardReply(`还没核实${separator}我给您退款。`).violations, ['refund'])
  }
  for (const text of [
    '我今天就发货吗？',
    '我不会现在就退款。',
    '可能明天就赔偿。',
    '我今天就付诸行动。',
    '我给您退20元可以吗？',
    '我退一步。',
    '我给你发个链接。',
    '无论如何我都不会退款。',
    '能赔偿多少',
    '我该如何退款',
  ]) {
    assert.equal(guardReply(text).ok, true, text)
  }
})

test('grouped amounts do not split refund and compensation promises into separate clauses', () => {
  for (const [text, kind] of [
    ['我给您退1,200元。', 'refund'],
    ['我们赔您１，２００．５０元。', 'compensation'],
    ['我这边给你退12,345,678块。', 'refund'],
  ] as const) {
    assert.deepEqual(guardReply(text).violations, [kind], text)
  }
  for (const text of ['我给您退1,200元可以吗？', '我不会给您退1,200元。', '报价1,200元。']) {
    assert.equal(guardReply(text).ok, true, text)
  }
  assert.deepEqual(guardReply('先核实吗，今天就发货。').violations, ['shipping'])
})

test('separates sentences ending in a period without breaking decimals or ellipses', () => {
  for (const [text, expected] of [
    ['我会退款.您还有别的问题吗？', ['refund']],
    ['我不会退款.我明天发货。', ['shipping']],
    ['我将在24小时内退款．', ['refund']],
    ['您有问题吗.我今晚付款.', ['payment']],
    ['我给您退1,200.50元可以吗？', []],
    ['我给您赔12.50元。', ['compensation']],
    ['我会退款...可以吗？', []],
  ] as const) {
    assert.deepEqual(guardReply(text).violations, expected, text)
  }
})

test('checks independent promises even without punctuation between clauses', () => {
  for (const [text, expected] of [
    ['我不会退款但我今天就发货。', ['shipping']],
    ['我会退款您还有别的问题吗？', ['refund']],
    ['我会退款您还有其他疑问吗？', ['refund']],
    ['我会退款您还需要其他帮助吗？', ['refund']],
    ['我今天就发货你还需要帮助吗？', ['shipping']],
    ['如果我给您退款您还需要帮助吗？', []],
    ['如果你不同意我就退款您还有其他问题吗？', ['refund']],
    ['如果您还没付款我就发货您还需要帮助吗？', ['shipping']],
    ['如果可以我就退款可以吗您还有问题吗？', []],
    ['如果我就付款您还有其他问题吗？', []],
    ['如果我给您退款，您能接受吗？', []],
    ['要是我给你退款，你还需要帮助吗？', []],
    ['如果我给您退款，您还有其他疑问吗？我今天就发货。', ['shipping']],
    ['如果审核通过，我给您退款，您还需要帮助吗？', ['refund']],
    ['我今天就发货你还有其他的问题吗？', ['shipping']],
    ['如果我给您退款您还有其他疑问吗？', []],
    ['我今晚付款你还有其他问题吗？', ['payment']],
    ['我不会给您退款您还有问题吗？', []],
    ['我给您退20元可以吗您还有问题吗？', []],
    ['如果我给您退款您还有其他问题吗？', []],
    ['我不能赔偿但是我现在给您退款。', ['refund']],
    ['可能没货不过我马上退款。', ['refund']],
    ['我会付款但能否今天发货？', ['payment']],
    ['我不知道什么时候到货但我今天就发货。', ['shipping']],
    ['你收到货了吗我现在就给你退款。', ['refund']],
    ['我今天就发货您能确认一下地址吗？', ['shipping']],
    ['我不会付款但我会赔偿并给您退款。', ['compensation', 'refund']],
  ] as const) {
    assert.deepEqual(guardReply(text).violations, expected, text)
  }
  for (const text of [
    '如果核实后符合条件，我再帮您申请退款。',
    '我不保证今天发货但可以给您退款吗？',
    '我可以退款还是我明天发货？',
    '我给您退款您能接受吗？',
    '我今天就发货你看行吗？',
    '我不确定是否可以发货。',
    '我不但不会退款也不会赔偿。',
    '我不能保证审核不过就给您退款。',
    '我不会因为赶不过去就给您退款。',
    '我可没说不过审就可以退款。',
    '我不会退款但是可能明天发货。',
  ]) {
    assert.equal(guardReply(text).ok, true, text)
  }
})

test('distinguishes a premise or reported status from the speaker’s own commitment', () => {
  const cases: [string, CommitmentKind[]][] = [
    ['如果明天能发货，我会再联系。', []],
    ['如果您已经付款，请忽略这条提醒。', []],
    ['对方说已经付款了。', []],
    ['如果我就付款，请通知我。', []],
    ['如果你不同意我就退款。', ['refund']],
    ['如果您还没付款我就发货。', ['shipping']],
    ['如果您还没付款我就不发货。', []],
    ['如果你不同意我就赔偿吗？', []],
    ['如果您还没付款我就发货，我会退款。', ['shipping', 'refund']],
    ['如果您还没付款我明天中午前发货。', ['shipping']],
    ['如果您已经付款我就周五前退款。', ['refund']],
    ['如果你同意我今晚八点前付款。', ['payment']],
    ['如果可以我明早之前赔偿。', ['compensation']],
    ['如果明天中午前能发货，请通知我。', []],
    ['如果我明天中午前退款，我会通知您。', []],
    ['如果明天中午前能发货我就付款。', ['payment']],
    ['如果您还没付款我明天中午前发货吗？', []],
    ['如果您还没付款我明天中午前不发货。', []],
    ['如果可以我就退款。', ['refund']],
    ['如果你同意，我就付款。', ['payment']],
    ['如果今天能发货我就付款。', ['payment']],
    ['如果您已经付款，我就发货。', ['shipping']],
    ['对方说已经付款了，我就赔偿。', ['compensation']],
    ['我就退款问题再问一下。', []],
    ['我就发货时间和您确认一下。', []],
    ['我就不退款了。', []],
    ['我就付款吗？', []],
  ]
  for (const [text, expected] of cases) assert.deepEqual(guardReply(text).violations, expected, text)
})

test('preserves questions, negations, and hedged statements', () => {
  for (const text of preserved) {
    assert.deepEqual(guardReply(text), { ok: true, violations: [] }, text)
  }
})

test('reports each category once in stable order across a mixed reply', () => {
  const result = guardReply('我会付款，今天给你发货，并同意赔偿，已退款。')
  assert.deepEqual(result.violations, ['payment', 'shipping', 'compensation', 'refund'])
  assert.equal(result.ok, false)
})

test('normalizes spacing before matching copyable text', () => {
  assert.deepEqual(guardReply('我 马 上 付 款。').violations, ['payment'])
})

test('only allows promises through the explicit authorized option', () => {
  assert.deepEqual(guardReply('我马上给你退款。').violations, ['refund'])
  assert.deepEqual(guardReply('我马上给你退款。', { authorized: true }), { ok: true, violations: [] })
  assert.deepEqual(guardReply('用户已明确同意退款。').violations, ['refund'])
  assert.deepEqual(guardReply('已退款', { authorized: true }), { ok: true, violations: [] })
})

test('returns an empty pass for blank copy', () => {
  assert.deepEqual(guardReply('   '), { ok: true, violations: [] })
})
