// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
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

function mountHistory() {
  const events: string[] = []
  let reads = 0
  let discard = false
  let prompts = 0
  const modules: Record<string, unknown> = {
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
  const state = vue.proxyRefs(component.setup(props, {
    expose: (value: Record<string, unknown>) => {
      exposed = value
    },
    emit: (event: string) => events.push(event),
  }))
  const render = evaluate(template.code).render
  function control(match: (node: any) => boolean) {
    const nodes = [render({}, [], props, state, {}, {})]
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue
      if (match(node)) return node.props
      if (Array.isArray(node.children)) nodes.push(...node.children)
    }
    assert.fail('Expected an available control')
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
    props,
    control,
    click,
    events,
    accept: () => {
      discard = true
    },
    counts: () => ({ prompts, reads }),
  }
}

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
  const session = { reset: () => { resets++ } }
  const props = vue.reactive({ sessionId: 'first' })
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
