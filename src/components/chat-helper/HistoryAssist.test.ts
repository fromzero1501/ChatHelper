// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import * as history from '../../services/chat-helper/history.ts'
import { runInNewContext } from 'node:vm'

const load = createRequire(import.meta.url)
const vue = load('vue')
const { parse, compileScript, compileTemplate } = load('vue/compiler-sfc')
const ts = load('typescript')

// Exercise the actual input bindings without a desktop, chat database or model.
const filename = 'HistoryAssist.vue'
const source = readFileSync(new URL(filename, import.meta.url), 'utf8')
const { descriptor, errors } = parse(source, { filename })
assert.deepEqual(errors, [])
const script = compileScript(descriptor, { id: 'history-assist' })
const template = compileTemplate({
  id: 'history-assist',
  filename,
  source: descriptor.template.content,
  compilerOptions: { bindingMetadata: script.bindings },
})
assert.deepEqual(template.errors, [])

function mountHistory(services: Record<string, unknown> = {}, storage?: object) {
  let storageReads = 0
  const events: string[] = []
  let reads = 0
  let discard = false
  let prompts = 0
  const modules: Record<string, unknown> = {
    './HistoryScopePicker.vue': { default: { name: 'HistoryScopePicker' } },
    './HistoryPreview.vue': { default: { name: 'HistoryPreview' } },
    './LocalScreenshot.vue': { default: { name: 'LocalScreenshot' } },
    '../../services/chat-helper/history': history,
    ...services,
    vue: { ...vue, onBeforeUnmount: () => {}, withDirectives: (node: unknown) => node },
    'vue-i18n': { useI18n: () => ({ t: (key: string) => key }) },
    '@/services': {
      useDataService: () => ({
        async getMembers() {
          reads++
          return []
        },
      }),
      useMessageService: () => ({}),
    },
  }
  function evaluate(code: string) {
    const result = ts.transpileModule(code, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
      reportDiagnostics: true,
    })
    assert.deepEqual(result.diagnostics, [])
    const exports: Record<string, any> = {}
    runInNewContext(result.outputText, {
      exports,
      require: (id: string) => modules[id] ?? {},
      window: {
        get localStorage() {
          storageReads++
          if (storage) return storage
          throw new Error('Storage unavailable')
        },
        confirm() {
          prompts++
          return discard
        },
      },
    })
    return exports
  }
  const props = vue.reactive({ sessionId: 'fixture', limits: '' })
  let exposed: Record<string, unknown> = {}
  const component = evaluate(script.content).default
  const state = vue.proxyRefs(
    component.setup(props, {
      expose: (value: Record<string, unknown>) => {
        exposed = value
      },
      emit: (event: string) => events.push(event),
    })
  )
  const render = evaluate(template.code).render
  function findNode(match: (node: any) => boolean) {
    const nodes = [render({ $t: (key: string) => key }, [], props, state, {}, {})]
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue
      if (match(node)) return node
      if (Array.isArray(node.children)) nodes.push(...node.children)
    }
    assert.fail('Expected a rendered node')
  }
  function control(match: (node: any) => boolean) {
    return findNode(match).props
  }
  function click(label: string) {
    const button = control((node) => node.type === 'button' && node.children?.trim?.() === label)
    assert.ok(!button.disabled)
    return button.onClick({})
  }
  return {
    state,
    exposed,
    evaluate,
    modules,
    storageReads: () => storageReads,
    props,
    findNode,
    control,
    click,
    events,
    accept: () => {
      discard = true
    },
    counts: () => ({ prompts, reads }),
  }
}

test('截图追加超限保留原勾选，成功后撤销旧预览和核对中的授权', async () => {
  const pasted = await import('../../services/chat-helper/pasted-conversation.ts')
  const { transcribeLines } = await import('../../services/chat-helper/screenshot.ts')
  const { state, click, events } = mountHistory({
    '../../services/chat-helper/pasted-conversation': pasted,
    '../../services/chat-helper/history': await import('../../services/chat-helper/history.ts'),
    '../../services/chat-helper/selection-context': await import('../../services/chat-helper/selection-context.ts'),
  })
  await click('粘贴双方对话 / 截图')
  const original = Array.from({ length: pasted.MAX_PASTED_LINES - 1 }, () => '对方：合成来信').join('\n')
  state.pasted = original
  await state.previewLocal()
  const id = state.snapshot.selection.messages.at(-1).messageId
  state.ids = [id]
  const prior = await state.approved()
  assert.ok(prior?.consent)
  const start = events.length
  const lines = [
    { side: '我' as const, text: '我来核实' },
    { side: '对方' as const, text: '再确认一下' },
  ]
  assert.ok(state.appendTranscript(transcribeLines(lines)))
  assert.equal(state.pasted, original)
  assert.deepEqual([...state.ids], [id])
  assert.deepEqual((await state.approved())?.consent, prior.consent)
  assert.ok(!events.slice(start).includes('invalidate'))

  const pending = state.approved()
  assert.equal(state.appendTranscript(transcribeLines(lines.slice(0, 1))), '')
  await assert.rejects(pending)
  assert.ok(events.slice(start).includes('invalidate'))
  assert.ok(!state.snapshot)
  assert.equal(state.ids.length, 0)
  assert.equal(await state.approved(), undefined)
  await state.previewLocal()
  assert.equal(state.snapshot.selection.messages.at(-1).messageId, id + 1)
  assert.equal(await state.approved(), undefined)
})

test('取消切换保留未追加的截图校对，不读取成员；确认后才清除并切换', async () => {
  const panel = mountHistory()
  await panel.click('粘贴双方对话 / 截图')
  let cleared = false
  panel.state.screenshot = {
    hasInput: true,
    clear() {
      cleared = true
    },
  }
  panel.events.length = 0
  await panel.click('选择会话记录')
  assert.equal(panel.state.source, 'paste')
  assert.equal(cleared, false)
  assert.deepEqual(panel.events, [])
  assert.deepEqual(panel.counts(), { prompts: 1, reads: 0 })
  panel.accept()
  await panel.click('选择会话记录')
  assert.equal(panel.state.source, 'session')
  assert.equal(cleared, true)
  assert.deepEqual(panel.counts(), { prompts: 2, reads: 1 })
})

test('私密限制变化后保留手写更正，临时文字处理前锁定关键词、成员和预览', async () => {
  const { state, props, control, click } = mountHistory()
  await click('选择会话记录')
  state.meId = 'self'
  state.otherId = 'peer'
  state.historyKeyword = '示例'
  state.ids = [1]
  state.observations = [{ editing: true, draft: '保留这段', decision: null }]
  props.limits = '新限制'
  assert.equal(state.observations.length, 0)
  assert.deepEqual([...state.detachedDrafts], ['保留这段'])
  const search = () => control((node) => node.type === 'input' && node.props.type === 'search')
  const picker = () => control((node) => node.props?.['onUpdate:meId'])
  assert.equal(search().disabled, true)
  assert.equal(picker().busy, true)
  assert.equal(picker()['show-progress'], false)
  await picker().onPreview()
  assert.equal(state.historyKeyword, '示例')
  assert.equal(state.detachedDrafts[0], '保留这段')
  await click('清除背景')
  assert.equal(state.detachedDrafts.length, 0)
  assert.equal(state.ids.length, 0)
  await click('选择会话记录')
  assert.equal(search().disabled, false)
  assert.equal(picker().busy, false)
})

test('只填本机金额也保护回复，取消切换方向或买卖身份时保留金额', async () => {
  const history = mountHistory()
  history.modules['../../services/chat-helper/transaction'] = await import('../../services/chat-helper/transaction.ts')
  function setup(filename: string, props: Record<string, unknown>) {
    const { descriptor, errors } = parse(readFileSync(new URL(filename, import.meta.url), 'utf8'), { filename })
    assert.deepEqual(errors, [])
    const script = compileScript(descriptor, { id: filename })
    const component = history.evaluate(script.content).default
    const exposed: Record<string, any> = {}
    const state = vue.proxyRefs(
      component.setup(props, { expose: (api: object) => Object.assign(exposed, api), emit: () => {} })
    )
    const template = compileTemplate({
      id: filename,
      filename,
      source: descriptor.template.content,
      compilerOptions: { bindingMetadata: script.bindings },
    })
    assert.deepEqual(template.errors, [])
    const render = history.evaluate(template.code).render
    return { state, exposed, render: () => render({}, [], props, state, {}, {}) }
  }
  const panel = setup('CommunicationPanel.vue', { scopeId: 'fixture' })
  const trade = setup('TradeCheck.vue', { draft: '' })
  panel.state.trade = trade.exposed
  Object.assign(history.props, { hasReplyInput: panel.exposed.hasInput })
  trade.state.side = 'buy'
  assert.equal(panel.exposed.hasInput(), false)
  trade.state.limit = '82'
  assert.equal((history.exposed.confirmClose as () => boolean)(), false)
  panel.state.selectMode('negotiation')
  assert.equal(panel.state.state.mode, 'negotiation')
  panel.state.selectMode('service')
  assert.equal(panel.state.state.mode, 'negotiation')
  assert.equal(trade.state.limit, '82')
  trade.state.limit = ''
  trade.state.quote = '98'
  assert.equal(panel.exposed.hasInput(), true)
  const target = { value: 'sell' }
  const select = (node: any): any =>
    node?.type === 'select' ? node : Array.isArray(node?.children) && node.children.map(select).find(Boolean)
  const onChange = select(trade.render()).props.onChange
  onChange({ target })
  assert.equal(target.value, 'buy')
  assert.equal(trade.state.quote, '98')
  assert.equal(history.counts().prompts, 3)
  history.accept()
  target.value = 'sell'
  onChange({ target })
  assert.equal(trade.state.side, 'sell')
  assert.equal(trade.state.quote, '')
  assert.equal(panel.exposed.hasInput(), false)
  panel.state.selectMode('service')
  assert.equal(panel.state.state.mode, 'service')
  assert.equal(history.counts().prompts, 4)
})

test('仅有回复输入时，取消收起、切换或清除背景不会丢失输入', async () => {
  const panel = mountHistory()
  const confirmClose = panel.exposed.confirmClose as () => boolean
  assert.equal(confirmClose(), true)
  let hasInput = true
  Object.assign(panel.props, { hasReplyInput: () => hasInput })
  assert.equal(confirmClose(), false)
  await panel.click('选择会话记录')
  assert.equal(panel.state.source, 'none')
  assert.equal(panel.counts().reads, 0)
  assert.ok(!panel.events.includes('identity'))
  hasInput = false
  await panel.click('粘贴双方对话 / 截图')
  hasInput = true
  const before = panel.events.length
  await panel.click('清除背景')
  assert.equal(panel.state.source, 'paste')
  assert.equal(panel.events.length, before)
  panel.accept()
  await panel.click('清除背景')
  assert.equal(panel.state.source, 'none')
  assert.equal(confirmClose(), true)
})

test('同一会话重试读取成功后清除旧错误，保留已填回复', async () => {
  const panel = mountHistory()
  await panel.click('选择会话记录')
  assert.ok(panel.state.error)
  Object.assign(panel.props, { hasReplyInput: () => true })
  panel.state.services.data.getMembers = async () => [{ platformId: 'me' }, { platformId: 'other' }]
  const before = panel.events.length
  await panel.click('重新读取成员')
  assert.equal(panel.state.members.length, 2)
  assert.equal(panel.state.error, '')
  assert.equal(panel.counts().prompts, 0)
  assert.ok(!panel.events.slice(before).includes('identity'))
})

test('取消改选任一成员时，恢复下拉框并保留原有身份和关键词', async () => {
  const panel = mountHistory()
  await panel.click('选择会话记录')
  const filename = 'HistoryScopePicker.vue'
  const { descriptor, errors } = parse(readFileSync(new URL(filename, import.meta.url), 'utf8'), { filename })
  assert.deepEqual(errors, [])
  const picker = panel.evaluate(compileScript(descriptor, { id: 'scope-picker' }).content).default
  panel.state.members = ['me', 'other', 'next'].map((id) => ({ id, label: id }))
  panel.state.meId = 'me'
  panel.state.otherId = 'other'
  panel.state.historyKeyword = '合成关键词'
  Object.assign(panel.props, { hasReplyInput: () => true })
  const bindings = panel.control((node) => node.props?.['onUpdate:meId'])
  const controls = picker.setup(
    { meId: 'me', otherId: 'other', members: panel.state.members, confirmChange: bindings['confirm-change'] },
    {
      expose: () => {},
      emit: (event: string, id: string) => bindings[`on${event[0].toUpperCase()}${event.slice(1)}`](id),
    }
  )
  const before = panel.events.length
  const target = { value: 'next' }
  controls.selectMe({ target })
  assert.equal(target.value, 'me')
  target.value = 'next'
  controls.selectOther({ target })
  assert.equal(target.value, 'other')
  assert.equal(panel.events.length, before)
  assert.equal(panel.state.historyKeyword, '合成关键词')
  assert.equal(panel.counts().prompts, 2)
  panel.accept()
  target.value = 'next'
  controls.selectOther({ target })
  assert.equal(panel.state.otherId, 'next')
  assert.equal(panel.state.historyKeyword, '')
  assert.ok(panel.events.slice(before).includes('identity'))
})

test('主动收起可取消，确认后才关闭；更换会话必须直接清除', async () => {
  const panel = mountHistory()
  await panel.click('粘贴双方对话 / 截图')
  panel.state.pasted = '对方：合成示例'
  const filename = 'ConversationAssist.vue'
  const source = readFileSync(new URL(filename, import.meta.url), 'utf8')
  const { descriptor, errors } = parse(source, { filename })
  assert.deepEqual(errors, [])
  const app = compileScript(descriptor, { id: 'conversation-assist' })
  let resets = 0
  const session = {
    reset: () => {
      resets++
    },
  }
  const props = vue.reactive({ sessionId: 'first' })
  let deactivate!: () => void
  panel.modules.vue = {
    ...vue,
    onBeforeUnmount: () => {},
    onDeactivated: (close: () => void) => {
      deactivate = close
    },
  }
  panel.modules['../../services/chat-helper/reply'] = { createReplySession: () => session }
  const component = panel.evaluate(app.content).default
  const state = vue.proxyRefs(component.setup(props, { expose: () => {}, emit: () => {} }))
  state.history = panel.exposed
  state.toggle()
  assert.equal(state.open, true)
  const initial = resets
  state.toggle()
  assert.equal(state.open, true)
  assert.equal(panel.state.pasted, '对方：合成示例')
  assert.equal(resets, initial)
  assert.equal(panel.counts().prompts, 1)
  props.sessionId = 'second'
  assert.equal(state.open, false)
  assert.equal(panel.counts().prompts, 1)
  assert.ok(resets > initial)
  const fresh = mountHistory()
  state.history = fresh.exposed
  state.toggle()
  state.toggle()
  assert.equal(state.open, false)
  assert.equal(fresh.counts().prompts, 0)
  state.history = panel.exposed
  panel.accept()
  state.toggle()
  state.toggle()
  assert.equal(state.open, false)
  assert.equal(panel.counts().prompts, 2)
  state.toggle()
  state.limits = '临时约束'
  const previous = resets
  deactivate()
  assert.equal(state.open, false)
  assert.equal(state.limits, '')
  assert.ok(resets > previous)
})

test('撤回选中的原话只保留改写过的手写文字，不保留证据或重复草稿', async () => {
  const { state, click, counts, events } = mountHistory()
  await click('选择会话记录')
  state.ids = [1, 2]
  const saved = { action: 'correct', correction: '本机已保存' }
  state.observations = [
    { editing: true, draft: '  保留手写原样  ', decision: saved },
    { editing: true, draft: '  保留手写原样  ', decision: null },
    { editing: true, draft: saved.correction, decision: saved },
    { editing: true, draft: '   ', decision: null },
    { editing: false, draft: '未编辑', decision: null },
  ]
  events.length = 0
  state.withdrawMessage(1)
  assert.deepEqual([...state.ids], [2])
  assert.equal(state.observations.length, 0)
  assert.deepEqual([...state.detachedDrafts], ['  保留手写原样  '])
  assert.ok(events.includes('invalidate'))
  state.withdrawMessage(2)
  assert.equal(state.ids.length, 0)
  assert.deepEqual([...state.detachedDrafts], ['  保留手写原样  '])
  await click('粘贴双方对话 / 截图')
  assert.equal(counts().prompts, 1)
  assert.equal(state.source, 'session')
  assert.deepEqual([...state.detachedDrafts], ['  保留手写原样  '])
  await click('清除背景')
  assert.equal(state.detachedDrafts.length, 0)
})

async function preparePastedCorrection() {
  const { state, click, control, findNode, storageReads } = mountHistory({
    '../../services/chat-helper/pasted-conversation': await import('../../services/chat-helper/pasted-conversation.ts'),
    '../../services/chat-helper/history': await import('../../services/chat-helper/history.ts'),
    '../../services/chat-helper/context-draft': await import('../../services/chat-helper/context-draft.ts'),
    '../../services/chat-helper/preview': await import('../../services/chat-helper/preview.ts'),
    '../../services/chat-helper/style-hints': await import('../../services/chat-helper/style-hints.ts'),
    '../../services/chat-helper/selection-context': await import('../../services/chat-helper/selection-context.ts'),
    '../../services/chat-helper/profile-session': await import('../../services/chat-helper/profile-session.ts'),
  })
  await click('粘贴双方对话 / 截图')
  state.pasted = '我：进展怎么样？\n对方：周一核对。\n对方：周二答复。'
  await state.previewLocal()
  assert.equal(state.snapshot?.status, 'ready')
  const messages = state.snapshot.selection.messages.slice(-2)
  assert.equal(messages.length, 2)
  state.ids = messages.map((message: { messageId: number }) => message.messageId)
  const observation = {
    summary: '合成观察',
    citations: messages.map(({ messageId, content }: { messageId: number; content: string }) => ({
      messageId,
      quote: content,
    })),
  }
  state.observations = [{ editing: true, draft: '本次更正', decision: null, observation }]
  return { state, click, control, findNode, storageReads, messages, observation, row: state.observations[0] }
}

test('核对原话时高亮不在引文前后添加空格', async () => {
  const { findNode, messages, observation } = await preparePastedCorrection()
  observation.citations[0].quote = '核对'
  const quote = findNode((node) => node.type === 'blockquote')
  const mark = quote.children.find((child: any) => child.type === 'mark')
  assert.equal(mark.children, '核对')
  assert.equal(quote.children.map((child: any) => child.children).join(''), messages[0].content)
})

test('纯不可见字符不能覆盖本次手写更正，也不产生空白临时草稿', async () => {
  const { state, row, control, storageReads } = await preparePastedCorrection()
  row.decision = { action: 'correct', correction: '上次更正' }
  control((node) => node.type === 'button' && node.children?.trim?.() === 'common.cancel').onClick({})
  assert.equal(row.editing, false)
  assert.equal(row.draft, '')
  control((node) => node.type === 'button' && node.children?.trim?.() === 'writeCorrection').onClick({})
  assert.equal(row.editing, true)
  assert.equal(row.draft, '上次更正')
  const apply = () => control((node) => node.type === 'button' && node.children?.trim?.() === 'applyOnce')
  assert.equal(apply().disabled, false)
  row.draft = '\u200b\u2060\uFE0F'
  assert.equal(apply().disabled, true)
  await state.review(row, { action: 'correct', correction: row.draft })
  assert.equal(row.decision.correction, '上次更正')
  assert.equal(row.editing, true)
  state.revokeSharing()
  assert.equal(state.detachedDrafts.length, 0)
  assert.equal(storageReads(), 0)
})

test('粘贴更正只在当前预览生效，不读取本机纠错库，清除背景后不复用', async () => {
  const { state, click, storageReads, observation, row } = await preparePastedCorrection()

  // A mismatched quote must leave the correction available for retry.
  const [citation] = observation.citations
  const quote = citation.quote
  citation.quote = '原文中没有这句话'
  await state.review(row, { action: 'correct', correction: row.draft })
  assert.equal(state.error, 'changeFailure')
  assert.equal(row.decision, null)
  assert.equal(row.editing, true)
  assert.equal(row.draft, '本次更正')
  assert.equal(storageReads(), 0)

  citation.quote = quote
  await state.review(row, { action: 'correct', correction: row.draft })
  assert.equal(state.error, '')
  assert.equal(row.decision?.action, 'correct')
  assert.equal(row.decision.correction, '本次更正')
  assert.equal(row.editing, false)
  assert.equal(row.draft, '')
  assert.equal(storageReads(), 0)
  await click('清除背景')
  await click('粘贴双方对话 / 截图')
  assert.equal(state.snapshot, undefined)
  assert.equal(state.observations.length, 0)
  assert.equal(state.pasted, '')
  assert.equal(storageReads(), 0)
})

test('等待核对时继续编辑不丢新草稿，撤回原话后迟到的更正不能生效', async () => {
  const { state, storageReads, messages, row } = await preparePastedCorrection()
  const firstSave = state.review(row, { action: 'correct', correction: row.draft })
  assert.equal(state.saving, true)
  row.draft = '继续编辑的内容'
  await firstSave
  assert.equal(row.decision?.correction, '本次更正')
  assert.equal(row.editing, true)
  assert.equal(row.draft, '继续编辑的内容')

  const pending = state.review(row, { action: 'correct', correction: row.draft })
  assert.equal(state.saving, true)
  state.withdrawMessage(messages[0].messageId)
  await pending
  assert.equal(state.saving, false)
  assert.equal(state.observations.length, 0)
  assert.deepEqual([...state.detachedDrafts], ['继续编辑的内容'])
  assert.equal(row.decision.correction, '本次更正')
  assert.equal(storageReads(), 0)
})

test('本机会话无法访问存储时不伪装成已保存，也不丢失更正草稿', async () => {
  const { state, click, storageReads } = mountHistory()
  await click('选择会话记录')
  state.snapshot = { status: 'ready', sessionId: 'fixture' }
  state.observations = [{ editing: true, draft: '保留草稿', decision: null }]
  const row = state.observations[0]
  await state.review(row, { action: 'correct', correction: row.draft })
  assert.equal(storageReads(), 1)
  assert.equal(state.error, 'unavailable')
  assert.equal(row.decision, null)
  assert.equal(row.editing, true)
  assert.equal(row.draft, '保留草稿')
  assert.equal(state.saving, false)
})

async function sessionReviewFixture() {
  const { selectHistory } = await import('../../services/chat-helper/history.ts')
  const scope = { sessionId: 'fixture', meId: 'self', otherId: 'peer' }
  const selection = selectHistory({
    ...scope,
    messages: ['周一核对清单。', '周二回复结果。'].map((content, index) => ({
      sessionId: scope.sessionId,
      senderId: scope.otherId,
      speaker: '合成对方',
      messageId: index + 1,
      timestamp: index + 1,
      content,
    })),
  })
  const snapshot = { ...scope, status: 'ready', selection }
  return { scope, selection, snapshot }
}

test('会话原文重读失败保留草稿，重试可保存，撤回后迟到的核对不得再写入', async () => {
  const writes: string[] = []
  let attempts = 0
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  const { scope, selection, snapshot } = await sessionReviewFixture()
  const { state, click } = mountHistory(
    {
      '../../services/chat-helper/selection-context': await import('../../services/chat-helper/selection-context.ts'),
      '../../services/chat-helper/profile-session': await import('../../services/chat-helper/profile-session.ts'),
      '../../services/chat-helper/preview': await import('../../services/chat-helper/preview.ts'),
      '../../services/chat-helper/history-source': {
        async loadSessionHistoryPreview() {
          attempts++
          if (attempts === 1) throw new Error('Read failed')
          if (attempts === 3) await pending
          return snapshot
        },
      },
      '../../services/chat-helper/review-vault': {
        createReviewVault: () => ({
          async save(_target: unknown, decision: { correction: string }) {
            writes.push(decision.correction)
          },
        }),
      },
    },
    {}
  )
  await click('选择会话记录')
  state.meId = scope.meId
  state.otherId = scope.otherId
  state.snapshot = snapshot
  state.ids = selection.messages.map((message) => message.messageId)
  const observation = {
    summary: '合成观察',
    citations: selection.messages.map(({ messageId, content }) => ({ messageId, quote: content })),
  }
  state.observations = [{ editing: true, draft: '原样保留', decision: null, observation }]
  const row = state.observations[0]
  const save = () => state.review(row, { action: 'correct', correction: row.draft })
  await save()
  assert.equal(attempts, 1)
  assert.equal(state.error, 'changeFailure')
  assert.equal(row.editing, true)
  assert.equal(row.draft, '原样保留')
  assert.equal(state.saving, false)
  assert.deepEqual(writes, [])

  await save()
  assert.equal(state.error, '')
  assert.equal(row.editing, false)
  assert.deepEqual(writes, ['原样保留'])

  row.editing = true
  row.draft = '不应落盘'
  const retry = save()
  assert.equal(attempts, 3)
  state.withdrawMessage(1)
  release()
  await retry
  assert.deepEqual(writes, ['原样保留'])
  assert.equal(state.observations.length, 0)
  assert.deepEqual([...state.detachedDrafts], ['不应落盘'])
  assert.equal(state.saving, false)
})

async function sessionReviewObservation() {
  const { scope, selection, snapshot } = await sessionReviewFixture()
  const profile = await import('../../services/chat-helper/profile-session.ts')
  const ids = selection.messages.map(({ messageId }) => messageId)
  const [observation] = profile.bindObservations(scope, selection.messages, ids, [
    {
      summary: '合成观察',
      citations: selection.messages.map(({ messageId, content }) => ({ messageId, quote: content })),
    },
  ])
  assert.ok(observation)
  return { scope, selection, snapshot, profile, ids, observation }
}

test('放弃本机重试后不读取旧记录、不显示过期推测，保留已存更正', async () => {
  const { scope, selection, snapshot, profile, ids, observation } = await sessionReviewObservation()
  const vault = await import('../../services/chat-helper/review-vault.ts')
  const originals = new Map(selection.messages.map(({ messageId, content }) => [messageId, content] as const))
  const data = new Map<string, string>()
  let discard = true
  let reads = 0
  const storage = {
    getItem(key: string) {
      reads++
      if (discard && reads === 1) queueMicrotask(() => state.discardReviews())
      return data.get(key) ?? null
    },
    setItem(key: string, value: string) {
      data.set(key, value)
    },
    removeItem(key: string) {
      data.delete(key)
    },
  }
  const { state, click } = mountHistory(
    {
      '../../services/chat-helper/selection-context': await import('../../services/chat-helper/selection-context.ts'),
      '../../services/chat-helper/profile-session': profile,
      '../../services/chat-helper/preview': await import('../../services/chat-helper/preview.ts'),
      '../../services/chat-helper/history-source': { loadSessionHistoryPreview: async () => snapshot },
      '../../services/chat-helper/review-vault': vault,
    },
    storage
  )
  await click('选择会话记录')
  state.meId = scope.meId
  state.otherId = scope.otherId
  state.snapshot = snapshot
  state.ids = ids
  await vault
    .createReviewVault(storage)
    .save(
      { ...scope, originals },
      { ...profile.profileScope(scope), observation, action: 'correct', correction: '先确认清单' }
    )
  const saved = [...data]
  assert.equal(saved.length, 1)
  state.pendingReviews = [observation]
  await state.retryReviews()
  assert.equal(reads, 1)
  assert.equal(state.observations.length, 0)
  assert.equal(state.pendingReviews, undefined)
  assert.equal(state.pending, false)
  assert.deepEqual([...data], saved)

  discard = false
  state.pendingReviews = [observation]
  await state.retryReviews()
  assert.equal(state.observations[0].decision?.correction, '先确认清单')
  assert.equal(state.pendingReviews, undefined)
})

test('原文已核对但更正尚未写入时撤回，保留原决定和未保存草稿', async () => {
  const { scope, selection, snapshot, profile, ids, observation } = await sessionReviewObservation()
  const vault = await import('../../services/chat-helper/review-vault.ts')
  const originals = new Map(selection.messages.map(({ messageId, content }) => [messageId, content] as const))
  const target = { ...scope, originals }
  const data = new Map<string, string>()
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  }
  const local = vault.createReviewVault(storage)
  await local.save(target, { ...profile.profileScope(scope), observation, action: 'reject' })
  const { state, click } = mountHistory(
    {
      '../../services/chat-helper/selection-context': await import('../../services/chat-helper/selection-context.ts'),
      '../../services/chat-helper/profile-session': profile,
      '../../services/chat-helper/preview': await import('../../services/chat-helper/preview.ts'),
      '../../services/chat-helper/history-source': { loadSessionHistoryPreview: async () => snapshot },
      '../../services/chat-helper/review-vault': {
        ...vault,
        createReviewVault: () => ({
          ...local,
          save(...args: Parameters<typeof local.save>) {
            const pending = local.save(...args)
            state.withdrawMessage(ids[0])
            return pending
          },
        }),
      },
    },
    storage
  )
  await click('选择会话记录')
  state.meId = scope.meId
  state.otherId = scope.otherId
  state.snapshot = snapshot
  state.ids = ids
  const draft = '先核对清单，再确认时间'
  state.observations = [{ observation, decision: { action: 'reject' }, editing: true, draft }]
  await state.review(state.observations[0], { action: 'correct', correction: draft })

  assert.deepEqual([...state.ids], ids.slice(1))
  assert.deepEqual([...state.detachedDrafts], [draft])
  assert.equal(state.observations.length, 0)
  assert.equal(state.saving, false)
  assert.deepEqual(await local.load(target, observation), { action: 'reject' })
  assert.equal(data.size, 1)
})

test('原话核对失败后不能复用待重试的观察，也不查询本机更正', async () => {
  const { scope, snapshot, profile, ids, observation } = await sessionReviewObservation()
  const vault = await import('../../services/chat-helper/review-vault.ts')
  let checks = 0
  let reads = 0
  const storage = {
    getItem() {
      reads++
      return null
    },
  }
  const { state, click } = mountHistory(
    {
      '../../services/chat-helper/selection-context': await import('../../services/chat-helper/selection-context.ts'),
      '../../services/chat-helper/profile-session': profile,
      '../../services/chat-helper/preview': await import('../../services/chat-helper/preview.ts'),
      '../../services/chat-helper/history-source': {
        async loadSessionHistoryPreview() {
          checks++
          throw new Error('Read failed')
        },
      },
      '../../services/chat-helper/review-vault': vault,
    },
    storage
  )
  await click('选择会话记录')
  state.meId = scope.meId
  state.otherId = scope.otherId
  state.snapshot = snapshot
  state.ids = ids
  state.pendingReviews = [observation]
  await state.retryReviews()
  assert.equal(checks, 1)
  assert.equal(reads, 0)
  assert.equal(state.pendingReviews, undefined)
  assert.equal(state.observations.length, 0)
  assert.equal(state.pending, false)
  assert.ok(state.error)

  await state.retryReviews()
  assert.equal(checks, 1)
  assert.equal(reads, 0)
  assert.equal(state.observations.length, 0)
})
