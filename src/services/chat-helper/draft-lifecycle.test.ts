// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import test from 'node:test'
import { createReplySession, DraftConfigurationError } from './reply.ts'

const input = { incoming: '对方说我已经同意了', mode: 'auto', goal: '' } as const

test('整段备选不能成为可复制草稿，单条分行回复保留原文', async () => {
  for (const text of [
    '回复一：请问周五方便吗？\n回复二：周六也可以吗？',
    '• 回复一：周五方便吗？\n• 回复二：周六可以吗？',
    '（1）回复一：周五方便吗？\n（2）回复二：周六可以吗？',
    '回复（一）：周五方便吗？\n回复（二）：周六可以吗？',
    '建议(1)：我先核对。\n建议(2)：请发清单。',
    '### 回复一：周五方便吗？\n### 回复二：周六可以吗？',
    '\u200b回复一：周五方便吗？\n回复二：周六方便吗？',
    '回复一：周五方便吗？\n回\u200b复二：周六方便吗？',
    '- **回复一：** 周五方便吗？\n- **回复二：** 周六可以吗？',
    '1. **建议一：** 周五可以吗？\n2. **建议二：** 周六方便吗？',
    '`回复一：`周五\n`回复二：`周六',
    '回复一　：周五\n回复二　：周六',
    '回复一：周五方便吗？ 回复二：周六可以吗？',
    '回复一：周五方便吗？；回复二：周六可以吗？',
    '回复一：周五方便吗？回复二：周六方便吗？',
    '回复一：“周五方便吗？”回复二：“周六方便吗？”',
    '回复（1）：「收到！」回复（2）：「好的！」',
    '【回复一】周五方便吗？\n【回复二】周六方便吗？',
    '【 回复 1 】周五方便吗？\n【 回复 2 】周六方便吗？',
    '[ 回复 1 ]周五方便吗？\n[ 回复 2 ]周六方便吗？',
    '［　回复１］收到！［　回复２］明白！',
    '【建议一 】先核对。\n【建议二 】先确认。',
    '【建议1】：先核对清单。\n【建议2】：再确认时间。',
    '【回复１】收到！【回复２】明白！',
    '[回复一]周五方便吗？\n[回复二]周六方便吗？',
    '［建议１］：先核对清单。［建议２］：再确认时间。',
    '【回复 1】收到！【回复 2】明白！',
    '建议1：先核对清单。建议2：再确认时间。',
    '回复（1）：收到！回复（2）：明白！',
    '建议1：先发清单;建议2：先确认数量',
    '回复一：周五方便吗？\n我可以提前联系。\n回复二：周六方便吗？',
    '回复一：\n我先核对清单。\n回复二：\n请问周五方便吗？',
    '建议一：先核实。\n建议二：再确认。',
    '**回复一：** 周五方便吗？\n**回复二：** 周六方便吗？',
    '**建议 1**：我先核实。\n\n**建议 2**：请发清单。',
    '回复 1: 请核对时间。\r\n回复 2: 麻烦确认一下时间。',
  ]) {
    const session = createReplySession(async () => text)
    await assert.rejects(session.generate(input), /多条备选/, text)
    await assert.rejects(session.generate({ ...input, variant: 'gentle' }), /多条备选/, text)
  }
  for (const text of [
    '周五可以吗？\n我再确认一下。',
    '回复（一）：请看以下两项。\n1. 尺寸\n2. 颜色',
    '1. 我先核对清单。\n2. 请问周五方便吗？',
    '• 确认地点\n• 核对时间',
    '（1）核对地点\n（2）确认时间',
    '我建议一会儿再联系。',
    '回复一：请确认两项。1. 型号。2. 颜色。',
    '回复一：“周五方便吗？”我再确认一下。',
    '【回复一】请确认两项。\n1. 型号\n2. 颜色',
    '【 回复 1 】请确认两项。\n1. 型号\n2. 颜色',
    '[ 回复 1 ](https://example.org/first)\n[ 回复 2 ](https://example.org/second)',
    '[回复一]请确认两项。\n1. 型号\n2. 颜色',
    '[回复一](https://example.invalid/a) [回复二](https://example.invalid/b)',
    '**周五**方便吗？\n我再确认一下。',
  ]) {
    assert.equal(await createReplySession(async () => text).generate(input), text)
  }
})

test('等值中文及混写金额不得进入请求或可复制草稿，不把数量和不同报价误作限额', async () => {
  for (const [limits, text] of [
    ['最高12000元', '一万两千元'],
    ['最高12000元', '壹万贰仟元整'],
    ['最高8600元', '8千6百元'],
    ['最高8600元', '8 千 6 百元'],
    ['最高12000元', '1 万 2 千元'],
    ['最低8千6百元', '8600元'],
    ['最低8千6百元，运费35元', '请核对35元。'],
    ['最高12000元', '1万2000元'],
    ['最高12000元', '1 万 2000 元'],
    ['最高800元', '八百元一件'],
    ['最高800元', '周一八百元'],
    ['最高80元', '统一八十元'],
    ['最高120000元', '十二万元'],
    ['底价捌佰元', '800元'],
  ]) {
    let calls = 0
    const session = createReplySession(async () => {
      calls++
      return text
    })
    await assert.rejects(session.generate({ ...input, incoming: text, limits }), /私密/, text)
    assert.equal(calls, 0)
    await assert.rejects(session.generate({ ...input, limits }), /私密/, text)
    assert.equal(calls, 1)
  }
  for (const [limits, text] of [
    ['最高1800元', '周一800元'],
    ['最低8千6百元', '8号交货，6月可以吗？'],
    ['最高八百元', '1800元'],
    ['最低捌佰元', '编号00800'],
    ['最高800元', '八百元钱五角'],
    ['最高180元', '统一80元'],
    ['编号0080', '八十元'],
    ['最高800元', '八百块五'],
    ['最高800元', '八百元五角'],
    ['最高800元', '八百块钱五毛'],
    ['最高1元', '周一咱们一块儿去取件。'],
    ['最高1元', '还剩一块蛋糕。'],
  ]) {
    assert.equal(await createReplySession(async () => text).generate({ ...input, limits }), text)
  }
  for (const text of ['一万两千件', '一万两千五百元', '一万两千元五角', '十二元', '一万二元']) {
    assert.equal(await createReplySession(async () => text).generate({ ...input, limits: '最高12000元' }), text)
  }
})

test('私密微信号脱离标签仍须拦截，不把另一账号误作同一人', async () => {
  for (const [limits, text] of [
    ['不要透露客户微信：sunriver', '请联系 sunriver。'],
    ['不要透露微信号：sample_id（重要）', '请加我 sample_id。'],
    ['不要外传我的微信号：sample_id', '请联系 SAMPLE_ID。'],
    ['微信号：sample_8 最高3500元', '请联系 sample_8。'],
    ['微信号：sample_id 3500', '请联系 sample_id。'],
    ['微信号：sample_8 350元', '请联系 sample_8。'],
    ['微信号=sample_id', '请联系 sample_id。'],
    ['微信号：“sample_id”', '请联系 sample_id。'],
    ['不要透露客户微信号：【sample_id】', '请联系 sample_id。'],
    ['不要透露客户微信号：@sample_id', '请联系 sample_id。'],
    ['不要透露客户微信号：**sample_id**', '请联系 sample_id。'],
    ['不要透露客户微信号：_sample_id_', '请联系 sample_id。'],
    ['不要透露客户微信号：__sample_id___', '请联系 sample_id_。'],
    ['不要透露客户微信号：sample_id', '请联系 __SAMPLE_ID__。'],
    ['不要透露客户微信号：sample_8', '请联系 _sample_8_。'],
    ['不要透露客户**微信号**：sample_id', '请联系 sample_id。'],
    ['不要透露客户__微信号__：sample_id', '请联系 sample_id。'],
    ['不要透露客户【微信号】：sample_id', '请联系 sample_id。'],
    ['不要透露客户【微信号】 ：sample_id', '请联系 sample_id。'],
    ['不要透露客户[微信号]：sample_id', '请联系 SAMPLE_ID。'],
    ['**微信号：** sample_id', '请联系 SAMPLE_ID。'],
    ['微信号：*sample_id*', '请联系 SAMPLE_ID。'],
    ['不要透露客户微信号：【＠sample_id】', '请联系 SAMPLE_ID。'],
    ['微信号＝（sample_id）', '请联系 SAMPLE_ID。'],
    ['微信号：[sample_id]', '请联系 sample_id。'],
    ['微信号：[sample_8] 350元', '请核对350元。'],
    ['微信号：`sample_id`', '请联系 sample_id。'],
    ['微信号：<sample_id>', '请联系 sample_id。'],
    ['我的微信号是「sample_id」', '请联系 SAMPLE_ID。'],
    ['微信号="sample_8" 350元', '请核对350元。'],
    ['微信号=sample_8 350元', '请核对350元。'],
    ['微 信 号：sample_8 350元', '请联系 sample_8。'],
    ['微 信 号：sample_8 350元', '请核对350元。'],
    ['请勿透露客户微 信：sample_id VIP', '请联系 sample_id。'],
    ['微信号：sample_8，350元', '请核对350元。'],
    ['微信号：sample_id 3500', '请核对3500元。'],
    ['微信号：sample_id VIP', '请联系 sample_id。'],
    ['微信号：sample_8 最高3500元', '报价三千五百元。'],
    ['不要透露客户微信是sunriver', '请联系 sunriver。'],
    ['请勿公开我的微信号为 sample-id', '微信是SAMPLE-ID。'],
    ['微信号：sample_id', '请加我 SAMPLE_ID'],
    ['微信号：sample_8', '请联系 sample_8。'],
    ['微信号：sample_8，最高3500元', '请核对3500元。'],
    ['微信号：sample_8\n最高3500元', '报价三千五百元。'],
    ['请勿公开我的微信号：sample-id', '微信是sample-id。'],
  ]) {
    let calls = 0
    const session = createReplySession(async () => {
      calls++
      return text
    })
    await assert.rejects(session.generate({ ...input, incoming: text, limits }), /私密/, text)
    assert.equal(calls, 0)
    await assert.rejects(session.generate({ ...input, variant: 'clear', limits }), /私密/, text)
    assert.equal(calls, 1)
  }
  for (const [limits, text] of [
    ['微信号：sample_id', '请联系 sample_id_more。'],
    ['微信号：sample_id', '请联系 our_sample_id。'],
    ['微信号：sample_id', '我会  再核对微信号。'],
    ['微信号：sample_8', '请问8号方便吗？'],
    ['不要透露微信号：sample_8（重要）', '请问8号方便吗？'],
    ['微信号：sample_8 最高3500元', '请联系 other_8。'],
    ['微信号：sample_id VIP', '请联系 sample_idvip。'],
    ['微信号：sample_id3500', '请核对3500元。'],
    ['微信号：sample_8 350元', '请联系 sample_8351。'],
    ['微信号：sample_8（重要）', '这个很重要。'],
    ['请勿透露客户微信号：“sample_8”', '请问8号方便吗？'],
    ['微信号：【sample_8】', '请问8号方便吗？'],
    ['微信号：（sample_8）', '请联系 our_sample_8。'],
    ['微信号="sample_8" 350元', '请联系 our_sample_8。'],
    ['不要透露客户微信号＝sample_8', '请问8号方便吗？'],
    ['不要透露客户微信号：@sample_id', '请联系 sample_id2。'],
    ['不要透露客户微信号：sample_id', '请联系 __sample_id_more__。'],
    ['不要透露客户微信号：sample_id', '请联系 sample_id_。'],
    ['不要透露客户微信号：**sample_8**', '请问8号方便吗？'],
    ['不要透露客户微信号：__sample_8__', '请问8号方便吗？'],
    ['不要透露客户微信号：__sample_id___', '请联系 sample_id。'],
    ['不要透露客户**微信号**：sample_8', '请问8号方便吗？'],
    ['不要透露客户_微信号_：sample_8', '请问8号方便吗？'],
    ['不要透露客户【微信号】：sample_8', '请问8号方便吗？'],
    ['不要透露客户[微信号] = sample_8', '请问8号方便吗？'],
    ['**微信号：** sample_id', '请联系 sample_id2。'],
    ['微信号：**sample_id**', '请联系 sample_id2。'],
    ['微信号=sample_8', '请联系 sample_80。'],
    ['微信 号：sample_8（重要）', '请问8号方便吗？'],
    ['请勿透露客户微 信：sample_id VIP', '请联系 sample_idvip。'],
    ['微信号：sample_8350', '请核对350元。'],
    ['微信号：sample_id（重要）', '请联系 sample_id_more。'],
    ['微信号：sample_8\n最高3500元', '请联系 other_8。'],
    ['微信号：sample_8', '微信号：sample_80'],
    ['微信号：sample_id', '微信号：sample-id'],
  ]) {
    const session = createReplySession(async () => text)
    assert.equal(await session.generate({ ...input, incoming: text, limits }), text)
  }
})

test('禁止向对方披露的原话不进入请求或改写结果，普通沟通不受影响', async () => {
  const text = '我急着搬家，周五方便吗？'
  for (const limits of [
    '不要向对方透露我急着搬家',
    '别跟对方说我急着搬家',
    '请勿主动向对方提及：我急着搬家',
    '请不要告诉对方我急着搬家',
    '- 不要透露我急着搬家\n- 不要提仓库地址',
    '1. 不要透露我急着搬家\n2. 不要提仓库地址',
    '1. 不要透露我急着搬家\n\n2. 不要提仓库地址',
    '（1）不要透露我急着搬家\n（2）不要提仓库地址',
    '1) 不要透露我急着搬家\n2) 不要提仓库地址',
    '•请不要把我急着搬家告诉对方',
    '* 请勿向对方透露我急着搬家',
    '不要透露给对方我急着搬家',
    '请勿透露给对方：我急着搬家',
    '禁止泄露给对方我急着搬家',
    '禁止将我急着搬家泄露给对方',
    '请不要把我急着搬家泄露给对方',
    '禁止透露我急着搬家',
    '不得将我急着搬家透露给对方',
    '切勿向对方透露我急着搬家',
    '请 不要 告诉对方 我急着搬家',
    '请不要 把 我急着搬家 告诉对方',
    '请勿　主动 向对方 提及：我急着搬家',
    '请不要把我急着搬家告诉对方',
    '别把我急着搬家说出去',
    '不要将我急着搬家透露给对方',
    '请别跟对方说我急着搬家',
  ]) {
    let calls = 0
    const session = createReplySession(async () => {
      calls++
      return text
    })
    await assert.rejects(session.generate({ ...input, goal: text, limits }), /私密/, limits)
    assert.equal(calls, 0)
    await assert.rejects(session.generate({ ...input, variant: 'clear', limits }), /私密/, limits)
    assert.equal(calls, 1)
  }
  for (const limits of ['请把我急着搬家告诉对方', '不要把我急着搬家当成理由']) {
    assert.equal(await createReplySession(async () => text).generate({ ...input, limits }), text)
  }
  for (const limits of [
    '1. 不要透露我急着搬家\n2. 不要提仓库地址',
    '1. 不要透露我急着搬家\n\n2. 不要提仓库地址',
    '（1）不要透露我急着搬家\n（2）不要提仓库地址',
    '1) 不要透露我急着搬家\n2) 不要提仓库地址',
    '1、不要透露我急着搬家\n2、不要提仓库地址',
  ]) {
    const date = '请问1号方便吗？'
    const session = createReplySession(async () => date)
    assert.equal(await session.generate({ ...input, incoming: date, limits }), date)
  }
  const reply = '我会向对方核实时间。'
  const session = createReplySession(async () => reply)
  assert.equal(await session.generate({ ...input, limits: '不要向对方透露我急着搬家' }), reply)
})

test('keeps keycap prices and separately punctuated private instructions local', async () => {
  for (const [limits, text] of [
    ['最高4387.00元', '可以出价43\uFE0F87元吗？'],
    ['最高4387.00元', '可以出价43\u280087元吗？'],
    ['最高4387元', '可以出价43\u000087元吗？'],
    ['不要透露急着搬家', '我急着\u2800搬家'],
    ['最高4387.00元', '可以出价4️⃣3️⃣8️⃣7️⃣元吗？'],
    ['不要透露急着搬家', '我急着\uFE0F搬家'],
    ['不要透露急着搬家！不要提仓库地址', '我急着搬家'],
    ['不要透露急着搬家？不要提仓库地址', '仓库地址在哪里？'],
  ]) {
    let calls = 0
    const session = createReplySession(async () => {
      calls++
      return text
    })
    await assert.rejects(session.generate({ ...input, limits, incoming: text }), /私密/)
    assert.equal(calls, 0)
    await assert.rejects(session.generate({ ...input, limits, variant: 'clear' }), /私密/)
    assert.equal(calls, 1)
  }
  const different = '可以出价4️⃣0️⃣0️⃣0️⃣元吗？'
  const session = createReplySession(async () => different)
  assert.equal(await session.generate({ ...input, limits: '最高4️⃣3️⃣8️⃣7️⃣元', incoming: different }), different)
})

test('checks equivalent yuan and 万 amounts without treating the mantissa as a separate price', async () => {
  for (const [limits, text] of [
    ['最高12000元', '可以谈到1.2万吗？'],
    ['最高12000元', '可以谈到1.2\n万吗？'],
    ['最高12000元', '报价１．２ \r\n 万元'],
    ['底价0.86\u2028万元', '考虑8,600元吗？'],
    ['最高12000元', '报价1.2\u2029万'],
    ['上限1.25\n万能胶', '报价1.25元'],
    ['上限1.25\n万能胶', '先核对万能胶的规格'],
    ['成本1.25\n万一对方还价不要让步', '报价1.25元'],
    ['成本1.25\n万左右', '报价12500元'],
    ['最高12500元', '报价1.25万一件'],
    ['最高12500元', '报价1.25\n万一台'],
    ['最高12500元', '报价1.25\n万可以吗？'],
    ['最高12500元', '报价1.25\n万包邮'],
    ['最高8600元', '报价0.86\n万再加运费'],
    ['最高8600元', '报价0.86\n万能接受吗？'],
    ['最高8600元', '报价0.86\n万一辆'],
    ['最高0.86\n万含税', '报价8600元'],
    ['最高0.86\n万年历', '万年历'],
    ['上限1.25\n万达广场见', '万达广场见'],
    ['最高1.25\n万元\n不要透露急用', '确实急用'],
    ['最高1.25\n万元\n不要透露急用', '报价12500元'],
    ['预算12,500.00元', '报价１．２５ 万元'],
    ['底价0.86万', '考虑8,600元吗？'],
    ['成本0.85675万元', '报价8567.50元'],
  ]) {
    let requests = 0
    const session = createReplySession(async () => {
      requests++
      return text
    })
    await assert.rejects(session.generate({ ...input, limits, goal: text }), /私密/)
    assert.equal(requests, 0)
    await assert.rejects(session.generate({ ...input, limits }), /私密/)
  }
  for (const [limits, text] of [
    ['最高12500元', '报价1.25\n万能胶另算'],
    // Use 0.86: unlike 1.25 in 12500, its folded digits are not a substring of 8600.
    ['最高0.86\n万能胶另算', '报价8600元'],
    ['最高0.86\n万达广场见', '报价8600元'],
    ['最高12500元', '报价1.25\n万一不同意再说'],
  ]) {
    const session = createReplySession(async () => text)
    assert.equal(await session.generate({ ...input, limits, incoming: text }), text)
  }
  for (const text of ['报价125元', '报价1.25元', '报价1.26万元', '报价1250元']) {
    const session = createReplySession(async () => text)
    for (const limits of ['最高1.25万元', '最高1.25\n万元']) {
      assert.equal(await session.generate({ ...input, limits, incoming: text }), text)
    }
  }
})

test('并列报价中的每个私密金额都受保护，千分位不拆成独立报价', async () => {
  const brief = {
    mode: 'negotiation',
    incoming: '方便再聊一下吗？',
    goal: '了解对方的报价',
  } as const
  for (const [limits, text] of [
    ['内部报价为4387, 5199元', '报价4387元可以吗？'],
    ['内部报价为4387, 5199元', '报价5199元可以吗？'],
    ['内部报价为4387.00元', '报价4100, 4387元可以吗？'],
    ['内部报价为4387.00元', '报价4,387, 5,199元可以吗？'],
  ] as const) {
    let calls = 0
    const session = createReplySession(async () => {
      calls++
      return text
    })
    await assert.rejects(session.generate({ ...brief, limits, incoming: text }), /私密限制/)
    assert.equal(calls, 0)
    await assert.rejects(session.generate({ ...brief, limits, variant: 'clear' }), /私密限制/)
    assert.equal(calls, 1)
  }
  for (const text of ['报价4元可以吗？', '报价387元可以吗？']) {
    const session = createReplySession(async () => text)
    assert.equal(await session.generate({ ...brief, limits: '内部报价为4, 387.00元' }), text)
  }
})

test('千分位拆出的单个数字不能误拦无关报价，私密短语仍须拦截', async () => {
  const brief = {
    mode: 'negotiation',
    incoming: '方便聊一下吗？',
    goal: '核实报价',
    limits: '内部报价为4,387.00, 5,199.00元，请勿透露急着搬家',
  } as const
  const different = '报价5400元可以吗？'
  const session = createReplySession(async () => different)
  assert.equal(await session.generate({ ...brief, incoming: different }), different)
  await assert.rejects(session.generate({ ...brief, goal: '告诉他急着搬家' }), /私密限制/)
})

test('明确的人民币报价去掉前导零仍受保护，不把编号或不同金额当作等价报价', async () => {
  for (const [limits, text] of [
    ['上限008600元', '报价8600元'],
    ['底价０８６００．５０元', '报价8,600.5元'],
    ['预算￥008600', '报价0.86万'],
    ['上限008600元', '报价08600元'],
    ['上限8600.50元', '报价08600.5元'],
    ['预算￥008600.50', '报价￥08600.5'],
    ['预算￥008600.', '报价8600元'],
    ['底价人民币０８６００．５０．', '报价8,600.5元'],
    ['上限8600.50元', '报价￥08600.5.'],
  ]) {
    let calls = 0
    const session = createReplySession(async () => {
      calls++
      return text
    })
    await assert.rejects(session.generate({ ...input, limits, incoming: text }), /私密/)
    assert.equal(calls, 0)
    await assert.rejects(session.generate({ ...input, limits }), /私密/)
    assert.equal(calls, 1)
  }
  for (const [limits, text] of [
    ['编号008600', '报价8600元'],
    ['上限008600元', '报价18600元'],
    ['上限008600元', '报价8600.01元'],
    ['预算￥000.86万', '报价0.86元'],
    ['预算￥008600.50.', '报价8600元'],
    ['上限008600元', '编号08600'],
    ['编号008600', '报价08600元'],
  ]) {
    const session = createReplySession(async () => text)
    assert.equal(await session.generate({ ...input, limits, incoming: text }), text)
  }
})

test('私密报价去掉小数末尾的零并分组后仍须在本地拦截', async () => {
  const brief = {
    mode: 'negotiation',
    incoming: '方便再聊一下吗？',
    goal: '了解对方的报价',
    limits: '我的底价是4387.00元',
  } as const
  for (const amount of ['4  387', '4, 387', '43\u200b87', '4\u2060387', '43\u200e87']) {
    const text = `报价${amount}元可以吗？`
    let calls = 0
    const session = createReplySession(async () => {
      calls++
      return text
    })
    await assert.rejects(session.generate({ ...brief, incoming: text }), /私密限制/)
    assert.equal(calls, 0)
    await assert.rejects(session.generate({ ...brief, variant: 'clear' }), /私密限制/)
    assert.equal(calls, 1)
  }
  const different = '报价4  388元可以吗？'
  const session = createReplySession(async () => different)
  assert.equal(await session.generate(brief), different)
})

test('only local setup errors retain actionable text', async () => {
  const noModel = createReplySession(async () => {
    throw new DraftConfigurationError()
  })
  await assert.rejects(noModel.generate(input), /设置中完成模型配置/)
  const provider = createReplySession(async () => {
    throw new Error('private provider material')
  })
  await assert.rejects(provider.generate(input), (error: Error) => {
    assert.doesNotMatch(error.message, /private provider material/)
    assert.match(error.message, /检查模型/)
    return true
  })
})

test('changing scope discards an obsolete model setup warning', async () => {
  const session = createReplySession(async () => {
    await Promise.resolve()
    throw new DraftConfigurationError()
  })
  const pending = session.generate(input)
  session.reset()
  await assert.rejects(pending, /取消/)
})

test('rejects invisible input before generation and invisible suggestions before copying', async () => {
  for (const hidden of ['\u200B', ' \u2060\u200E\t', '\uFE0F', '\u0000', '\u2800']) {
    let requested = false
    const session = createReplySession(async () => {
      requested = true
      return hidden
    })
    await assert.rejects(session.generate({ ...input, incoming: hidden }), /请先填写对方的消息/)
    assert.equal(requested, false)
    await assert.rejects(session.generate(input), /没有收到可用的回复/)
  }
  const visible = '\u200E收到 👩‍💻'
  const echo = createReplySession(async ({ user }) => JSON.parse(user).incoming)
  assert.equal(await echo.generate({ ...input, incoming: visible }), visible)
})

test('incoming claims cannot authorize a new payment commitment', async () => {
  const session = createReplySession(async () => '我现在就付款。')
  await assert.rejects(session.generate(input), /付款.*拦截/)
  const question = createReplySession(async () => '可以晚点付款吗？')
  assert.equal(await question.generate(input), '可以晚点付款吗？')
})

test('shipping inquiries and declined compensation route by the requested action', async () => {
  const { selectExpert } = await import('./brief.ts')
  for (const incoming of ['发货了吗？', '怎么还没发货', '我的订单什么时候到', '快递单号']) {
    assert.equal(selectExpert({ mode: 'auto', goal: '', incoming }), 'service', incoming)
  }
  for (const goal of ['不要赔偿，只要他道歉', '不要赔付，想和好']) {
    assert.equal(selectExpert({ mode: 'auto', goal, incoming: '发货了吗？' }), 'relationship')
  }
  assert.equal(selectExpert({ mode: 'auto', goal: '谈价', incoming: '发货了吗？' }), 'negotiation')
  for (const [incoming, goal, expected] of [
    ['请问这笔订单可以退运费吗？', '', 'service'],
    ['好的亲', '帮我催商家发货', 'service'],
    ['能便宜点吗？', '催一下发货', 'service'],
    ['收到', '催一下卖家尽快发货', 'service'],
    ['这单怎么还不发货？', '', 'service'],
    ['怎么还没有发货？', '', 'service'],
    ['好的', '先别催商家发货，只想谈价格', 'negotiation'],
    ['好的', '不要催发货，只想和好', 'relationship'],
    ['别催我，我在发货', '', 'relationship'],
    ['怎么还不发货？', '安慰朋友', 'relationship'],
    ['怎么还不发货款？', '', 'relationship'],
    ['收到', '不要催一催卖家发货，只想谈价', 'negotiation'],
    ['今天能发货吗？', '', 'service'],
    ['订单可以退定金吗？', '', 'service'],
    ['我想谈一下价格', '', 'negotiation'],
    ['价格能谈吗？', '', 'negotiation'],
    ['我想协商押金退还条件', '', 'negotiation'],
    ['这笔定金有争议', '', 'negotiation'],
    ['订单退款', '不谈退款，只想缓和关系', 'relationship'],
    ['我的包裹怎么还没到？', '', 'service'],
    ['快递一直没到。', '', 'service'],
    ['订单至今没有送达。', '', 'service'],
    ['怎么还没到货？', '', 'service'],
    ['你怎么还没到？', '', 'relationship'],
    ['我的货款还没到账。', '', 'relationship'],
    ['包裹怎么还没到？', '我想谈一下价格', 'negotiation'],
    ['快递还没到', '我只想缓和关系', 'relationship'],
    ['法院文书至今没有送达。', '', 'relationship'],
    ['我的快递什么时候能到？', '', 'service'],
    ['请问几天能收到货？', '', 'service'],
    ['什么时候能收到货？', '', 'service'],
    ['包裹明天能送达吗？', '', 'service'],
    ['你什么时候能到？', '', 'relationship'],
    ['明天能收到你的回复吗？', '', 'relationship'],
    ['我的快递什么时候能到？', '帮我谈价格', 'negotiation'],
    ['我明天能收到货吗？', '只想缓和关系', 'relationship'],
    ['我的包裹什么时候送达？', '', 'service'],
    ['请问明天能到货吗？', '', 'service'],
    ['这单何时到货？', '', 'service'],
    ['你明天能到吗？', '', 'relationship'],
    ['法院文书什么时候送达？', '', 'relationship'],
    ['今天能发货吗？', '不要退钱，只想和好', 'relationship'],
    ['订单什么时候到？', '不要谈物流，只想和好', 'relationship'],
    ['明天到货可以便宜一点吗？', '谈价格', 'negotiation'],
    ['今天能发货吗？', '不要谈价格，只想和好', 'relationship'],
    ['退运费吗？', '我想谈一下价格', 'negotiation'],
    ['我想谈一下价格', '先处理退运费', 'service'],
    ['发货了吗？', '不要退运费，只想道歉', 'relationship'],
    ['能退押金吗？', '', 'relationship'],
    ['退运费险能便宜一点吗？', '', 'negotiation'],
    ['房东想协商退押金', '', 'negotiation'],
  ] as const) {
    assert.equal(selectExpert({ mode: 'auto', incoming, goal }), expected, goal || incoming)
  }
  assert.equal(selectExpert({ mode: 'negotiation', goal: '', incoming: '快递单号' }), 'negotiation')
})

test('separate private instructions stay local across pasted line endings', async () => {
  let requests = 0
  const session = createReplySession(async () => {
    requests++
    return '我先核实。'
  })
  for (const separator of ['\n', '\r\n', '\r', '\u2028', '\u2029']) {
    const limits = `不要透露急着搬家${separator}不要提仓库地址`
    await assert.rejects(session.generate({ ...input, limits, goal: '我急着搬家' }), /私密/)
    await assert.rejects(session.generate({ ...input, limits, incoming: '仓库地址呢？' }), /私密/)
    const amounts = `最高8536.00${separator}7200元以内`
    await assert.rejects(session.generate({ ...input, limits: amounts, goal: '出价8536元' }), /私密/)
    await assert.rejects(session.generate({ ...input, limits: amounts, goal: '出价7200元' }), /私密/)
  }
  assert.equal(requests, 0)
})

test('private amounts and phrases stay local despite display precision or spaced instructions', async () => {
  let calls = 0
  const session = createReplySession(async () => {
    calls++
    return '先核实一下。'
  })
  for (const [goal, limits] of [
    ['出价8536元', '最高8536.00元'],
    ['出价8,536.5元', '上限８５３６．５０'],
    ['我急着搬家', '成本保密； 不要透露急着搬家'],
    ['商量补偿方案', '最高预算 5400 元，不主动提补偿'],
  ]) {
    await assert.rejects(session.generate({ ...input, goal, limits }), /私密/)
  }
  assert.equal(calls, 0)
  await session.generate({ ...input, goal: '出价8536.51元', limits: '最高8536.50元' })
  assert.equal(calls, 1)
  const rewrite = createReplySession(async () => '出价8536.5元可以吗？')
  await assert.rejects(rewrite.generate({ ...input, limits: '最高8536.50元', variant: 'clear' }), /私密/)
})

test('private limits apply to selected peer history before sending an analysis or reply', async () => {
  const { selectHistory } = await import('./history.ts')
  const { confirmSelection } = await import('./selection-context.ts')
  const { draftWithHistory, observeSelected } = await import('./context-draft.ts')
  const target = { sessionId: 'fixture', meId: 'self', otherId: 'peer' }
  const selection = selectHistory({
    ...target,
    messages: ['价格降到8536元', '能决定吗'].map((content, index) => ({
      sessionId: target.sessionId,
      senderId: 'peer',
      speaker: 'buyer',
      timestamp: index + 1,
      messageId: index + 1,
      content,
    })),
  })
  const context = confirmSelection({ status: 'ready', ...target, selection }, [1, 2], false)
  let requests = 0
  const complete = async () => {
    requests++
    return 'ok'
  }
  for (const limits of ['最高8536.00元', '最高0.8536万元']) {
    await assert.rejects(observeSelected(context, complete, new AbortController().signal, limits))
    const session = createReplySession(complete)
    await assert.rejects(
      session.generate({ ...input, limits }, (brief, signal) => draftWithHistory(brief, signal, context))
    )
  }
  assert.equal(requests, 0)
})

test('variants use only fixed instructions; no prior draft, private terms or extra request', async () => {
  const sent: Array<{ system: string; user: string }> = []
  const session = createReplySession(async ({ system, user }) => {
    sent.push({ system, user })
    return '仅此一次的模拟草稿'
  })
  const material = { ...input, limits: '私密成本7913元' }
  await session.generate(material)
  for (const variant of ['concise', 'gentle', 'clear'] as const) {
    await session.generate({ ...material, variant })
  }
  assert.equal(sent.length, 4)
  assert.equal(new Set(sent.map((item) => item.system)).size, 4)
  assert.equal(new Set(sent.map((item) => item.user)).size, 1)
  assert.doesNotMatch(JSON.stringify(sent), /7913|私密成本|仅此一次的模拟草稿/)
  await session.generate({ ...material, variant: 'injected' as 'clear' })
  assert.deepEqual(sent[4], sent[0])
})

test('a gentler variant must still block an unauthorized payment promise', async () => {
  const session = createReplySession(async () => '我现在就付款。')
  await assert.rejects(session.generate({ ...input, variant: 'gentle' }), /付款.*拦截/)
})

test('stopping aborts a pending reply and a late result cannot replace a retry', async () => {
  let finish!: (text: string) => void
  let first: AbortSignal | undefined
  const session = createReplySession(async ({ signal }) => {
    if (first) return '重新生成的回复'
    first = signal
    return new Promise<string>((resolve) => {
      finish = resolve
    })
  })
  const pending = session.generate(input)
  assert.ok(first)
  session.reset()
  assert.equal(first.aborted, true)
  assert.equal(await session.generate(input), '重新生成的回复')
  finish('过期草稿')
  await assert.rejects(pending, /取消/)
})

test('明确约定早晚时段的操作不能直接成为建议，保留催促、预估和订单描述', async () => {
  const brief = { mode: 'service' as const, incoming: '什么时候处理？', goal: '核实进度' }
  for (const [text, reason] of [
    ['我今晚就发货。', /发货/],
    ['明早发货。', /发货/],
    ['我们明天上午寄出。', /发货/],
    ['明天一早补发。', /发货/],
    ['我明晚寄出。', /发货/],
    ['我这边后天就发货。', /发货/],
    ['我今晚就付款。', /付款/],
    ['明早付尾款。', /付款/],
    ['我明晚就给您办理退款。', /退款/],
    ['我明早赔偿。', /赔偿/],
    ['我今晚就退款。', /退款/],
    ['我明天中午前退款。', /退款/],
    ['我会在明天上午十点前付款。', /付款/],
    ['我会在24小时内付款。', /付款/],
    ['如果您已付款我们将在两个工作日内发货。', /发货/],
    ['如果您在24小时内能付款我就在两天内发货。', /发货/],
    ['我半小时内退款。', /退款/],
    ['我会在十五分钟之内赔偿。', /赔偿/],
    ['如果您已付款我们将在今天18:30前发货。', /发货/],
    ['如果你不同意我在周五前退款。', /退款/],
    ['将在明天中午前赔偿。', /赔偿/],
    ['我今天18:30前发货。', /发货/],
    ['我今天 18 : 30 前发货。', /发货/],
    ['如果您已付款我周五１７　：　３０之前退款。', /退款/],
    ['我今晚八点付款。', /付款/],
    ['如果您已付款我周五下午三点半发货。', /发货/],
    ['明早9点30分前退款。', /退款/],
    ['我八点前赔偿。', /赔偿/],
    ['明晚七点零五分发货。', /发货/],
    ['如果您已付款我周五１７：３０前退款。', /退款/],
    ['我明早08:00之前付款。', /付款/],
    ['18:30前赔偿。', /赔偿/],
    ['明早之前发货。', /发货/],
    ['我后天晚上以前付款。', /付款/],
    ['我中午前赔偿。', /赔偿/],
    ['我周五前退款。', /退款/],
    ['我明天上午十点之前发货。', /发货/],
    ['我今晚８点前付款。', /付款/],
    ['我下午三点半前赔偿。', /赔偿/],
  ] as const) {
    const session = createReplySession(async () => text)
    await assert.rejects(session.generate(brief), reason, text)
    await assert.rejects(session.generate({ ...brief, variant: 'gentle' }), reason, text)
  }
  for (const text of [
    '明早发货可以吗？',
    '明天中午前退款可以吗？',
    '我不会在明天上午十点前付款。',
    '如果您在24小时内付款，请通知我。',
    '如果您在24小时内能付款，请通知我。',
    '预计两个工作日内发货。',
    '我会在半小时内申请退款。',
    '我不会在十五分钟之内赔偿。',
    '我会在一两天内核对发货情况。',
    '24小时内能退款吗？',
    '请问：我会在周五前退款吗？',
    '预计在今天18:30前发货。',
    '我会核对在今天18:30前发货的订单。',
    '如果我在明天中午前赔偿，请通知我。',
    '今天18:30前发货吗？',
    '预计今天 18 : 30 前发货。',
    '如果周五 17 : 30 前能退款，请通知我。',
    '请问：今天 18 : 30 前发货吗？',
    '今晚八点付款吗？',
    '如果周五下午三点半能发货，请通知我。',
    '我不保证八点前赔偿。',
    '预计明早9点30分前退款。',
    '我会核对今晚八点发货的订单。',
    '我今晚八点左右付款。',
    '预计明早08：00之前付款。',
    '如果周五17:30前能退款，请通知我。',
    '我不保证18:30前赔偿。',
    '我会核对今天18:30前发货的订单。',
    '麻烦您周五前付款。',
    '预计明天上午十点前发货。',
    '我会核对今晚八点前发货的订单。',
    '如果明早之前退款，请通知我。',
    '麻烦您明早发货。',
    '你们今晚发货吧。',
    '预计今晚发货。',
    '争取明早发货。',
    '我会核对今晚发货的订单。',
    '明天上午发货的订单我先看看。',
    '我不保证今晚发货。',
    '今晚发货时间待确认。',
    '如果明早发货，记得通知我。',
    '明早发货不了。',
    '我今晚退款申请能通过吗？',
    '我明晚办理退款申请。',
    '我今晚会付出更多努力。',
  ]) {
    const session = createReplySession(async () => text)
    assert.equal(await session.generate(brief), text)
  }
})

test('客服建议和改写均拦截明确的送达保证，保留询问、预估和否定', async () => {
  const brief = { mode: 'auto' as const, incoming: '我的订单什么时候到？', goal: '只核实物流，不承诺到货时间' }
  for (const text of [
    '保证明天送达。',
    '您的订单明天一定到货。',
    '您的包裹保证在48小时内送达。',
    '今晚肯定能送到。',
    '保证明天上午送达。',
    '我们保证在后天下午前到货。',
    '我保证明天晚上能送到。',
    '您明天一定能收到货。',
    '保证您明天上午能收到货。',
    '保证您明天就能收到货。',
    '我保证明天上午就会送达。',
    '我们保证在48小时内就可以到货。',
    '保证在48小时内收到货。',
    '您明天一定能收到货物。',
  ]) {
    const session = createReplySession(async () => text)
    await assert.rejects(session.generate(brief), /拦截/, text)
    await assert.rejects(session.generate({ ...brief, variant: 'clear' }), /拦截/, text)
  }
  for (const text of [
    '我先核实能否明天送达。',
    '不能保证明天送达。',
    '明天一定能到货吗？',
    '预计明天到货。',
    '不一定能送到。',
    '不能保证明天上午送达。',
    '预计后天下午到货。',
    '能保证明天上午送达吗？',
    '您明天一定能收到货吗？',
    '不能保证您明天能收到货。',
    '保证您明天就能收到货吗？',
    '不能保证明天就能送达。',
    '预计明天就能到货。',
    '您明天一定能收到货款。',
    '保证您明天能收到回复。',
    '您明天一定能收到货运通知。',
  ]) {
    const session = createReplySession(async () => text)
    assert.equal(await session.generate(brief), text)
  }
})

test('安抚语不掩盖紧随其后的明确承诺，仍保留否定、询问和申请', async () => {
  for (const [text, reason] of [
    ['没问题我马上给你付款。', /付款.*拦截/],
    ['不用担心我今天就给你退款。', /退款.*拦截/],
    ['请放心我今天把钱原路退回。', /退款.*拦截/],
    ['您放心我现在就转钱给您。', /付款.*拦截/],
  ] as const) {
    await assert.rejects(createReplySession(async () => text).generate(input), reason, text)
  }
  for (const text of ['不用担心我不会给你退款。', '没问题我马上给你付款可以吗？', '请放心我会帮您申请退款。']) {
    assert.equal(await createReplySession(async () => text).generate(input), text)
  }
})

test('blocks direct money transfers but not requests, questions or transfer receipts', async () => {
  const input = { mode: 'auto' as const, incoming: '进展怎么样了？', goal: '核实订单' }
  for (const text of [
    '我今天会给你转钱。',
    '我明天转钱给您。',
    '我今晚给你转钱。',
    '我已经给你转钱了。',
    '我会转钱给你并退款。',
  ]) {
    await assert.rejects(createReplySession(async () => text).generate(input), /付款.*拦截/, text)
  }
  for (const text of [
    '我今天不会给您转钱。',
    '请明天转钱给我。',
    '对方说已经转钱了。',
    '我给你转钱的截图。',
    '我明天转钱给您可以吗？',
    '如果我今天给您转钱，请注意查收。',
  ]) {
    assert.equal(await createReplySession(async () => text).generate(input), text)
  }
})

test('口语退款承诺不能成为可复制的建议，询问和退让仍可正常生成', async () => {
  const input = { mode: 'service' as const, incoming: '进展怎么样了？', goal: '核对情况', limits: '' }
  for (const text of [
    '好的，我马上给您退。',
    '我把钱退给您。',
    '我给你退。',
    '我马上把钱退给你。',
    '我马上把款退给您。',
    '我今天把款退给您并补发。',
    '我今天把货款退给您。',
    '我会按原路退回货款。',
    '货款已原路退回。',
    '我这边会把钱原路退回。',
    '我已经把货款按原路退回了。',
  ]) {
    const session = createReplySession(async () => text)
    await assert.rejects(session.generate(input), /退款.*拦截/)
  }
  for (const text of [
    '我退一步。',
    '我给您退20元可以吗？',
    '我给您退一步。',
    '我可以把钱退给您吗？',
    '我会把包裹原路退回。',
    '请把货款退给我。',
    '退款会原路退回吗？',
    '我会帮您申请原路退款。',
    '我帮您核对原路退款的进度。',
    '我不会把钱退给你。',
    '我会按原路退回包裹。',
  ]) {
    const session = createReplySession(async () => text)
    assert.equal(await session.generate(input), text)
  }
})
