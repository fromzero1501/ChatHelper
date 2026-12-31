import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test, { before } from 'node:test'
import { expertLabels, prepareBrief, type Brief } from '../../services/chat-helper/brief.ts'

// 可见回归护栏：
// 1. 切换会话作用域后仍显示上一会话的建议，或旧请求晚到把新会话内容覆盖（串人）。
// 2. 对方消息为空仍调用生成、或者没有中文错误提示。
// 3. 生成失败 / 空返回后没有错误反馈，或 loading 卡住无法再次生成。
// 4. 复制成功 / 失败没有反馈。
// 5. 默认不是自动推荐或缺少三个手动方向；模板缺输入、复制入口。

interface PanelState {
  mode: string
  incoming: string
  goal: string
  limits: string
  suggestion: string
  error: string
  copyStatus: string
  loading: boolean
}

interface PanelController {
  state: PanelState
  setScope(scopeId: string): void
  generate(): Promise<void>
  copySuggestion(): Promise<void>
  dispose(): void
}

interface ControllerOptions {
  prepare: (brief: Brief) => unknown
  generate: (brief: Brief) => Promise<string>
  beforeCopy?: () => Promise<boolean>
  copy: (text: string) => Promise<void>
}

interface ControllerModule {
  COMMUNICATION_MODES: readonly string[]
  createCommunicationPanelController: (options: ControllerOptions) => PanelController
}

const panelSource = readFileSync(new URL('./CommunicationPanel.vue', import.meta.url), 'utf8')

const scriptMatch = panelSource.match(/<script lang="ts">\r?\n([\s\S]*?)<\/script>/)
assert.ok(scriptMatch, 'CommunicationPanel.vue 缺少可执行的逻辑脚本块')
const stripped = stripTypeScriptTypes(scriptMatch[1], { mode: 'strip' })
let createCommunicationPanelController: ControllerModule['createCommunicationPanelController']
let COMMUNICATION_MODES: ControllerModule['COMMUNICATION_MODES']
before(async () => {
  const url = `data:text/javascript;base64,${Buffer.from(stripped).toString('base64')}`
  ;({ createCommunicationPanelController, COMMUNICATION_MODES } = (await import(url)) as ControllerModule)
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createController(overrides: Partial<ControllerOptions> = {}) {
  return createCommunicationPanelController({
    prepare: prepareBrief,
    generate: async () => '',
    copy: async () => {},
    ...overrides,
  })
}

test('同一建议复制时连续点击只写入一次，成功或失败后均可重试', async () => {
  for (const fail of [false, true]) {
    const clipboard = deferred<void>()
    let writes = 0
    const controller = createController({
      generate: async () => '明天见',
      copy: async () => {
        if (++writes === 1) await clipboard.promise
      },
    })
    controller.state.incoming = '明天方便吗？'
    await controller.generate()
    const first = controller.copySuggestion()
    const duplicate = controller.copySuggestion()
    if (fail) clipboard.reject(new Error('denied'))
    else clipboard.resolve()
    await Promise.all([first, duplicate])
    assert.equal(writes, 1)
    assert.equal(Boolean(controller.state.error), fail)
    await controller.copySuggestion()
    assert.equal(writes, 2)
    assert.equal(controller.state.error, '')
    controller.dispose()
  }
})

test('旧复制完成不会解除新建议的复制保护', async () => {
  const old = deferred<void>()
  const current = deferred<void>()
  let writes = 0
  const controller = createController({
    generate: async () => '同一句建议',
    copy: () => (++writes === 1 ? old.promise : current.promise),
  })
  controller.state.incoming = '明天方便吗？'
  await controller.generate()
  const previous = controller.copySuggestion()
  await controller.generate()
  const pending = controller.copySuggestion()
  old.resolve()
  await previous
  const duplicate = controller.copySuggestion()
  current.resolve()
  await Promise.all([pending, duplicate])
  assert.equal(writes, 2)
  controller.dispose()
})

test('旧复制完成或失败都不改变重新生成的同文建议状态', async () => {
  for (const fail of [false, true]) {
    const clipboard = deferred<void>()
    const started = deferred<void>()
    const controller = createController({
      generate: async () => '同一句建议',
      copy: () => {
        started.resolve()
        return clipboard.promise
      },
    })
    controller.state.incoming = '明天见吗？'
    await controller.generate()
    assert.equal(controller.state.suggestion, '同一句建议')
    const pending = controller.copySuggestion()
    await started.promise
    await controller.generate()
    assert.equal(controller.state.suggestion, '同一句建议')

    if (fail) clipboard.reject(new Error('clipboard unavailable'))
    else clipboard.resolve()
    await pending
    assert.equal(controller.state.copyStatus, '')
    assert.equal(controller.state.error, '')
    controller.dispose()
  }
})

test('默认使用自动方向，同时提供三个可手动选择的沟通方向', () => {
  assert.deepEqual([...COMMUNICATION_MODES], ['auto', 'relationship', 'negotiation', 'service'])
  for (const mode of ['relationship', 'negotiation', 'service'] as const) {
    assert.ok(expertLabels[mode])
  }
  const controller = createController()
  assert.equal(controller.state.mode, 'auto')
})

test('对方消息为空时不调用生成，并给出中文错误提示', async () => {
  let generateCalls = 0
  const controller = createController({
    generate: async () => {
      generateCalls += 1
      return '不应出现'
    },
  })
  controller.state.incoming = '   '
  await controller.generate()
  assert.equal(generateCalls, 0)
  assert.equal(controller.state.error, '请先填写对方的消息')
  assert.equal(controller.state.suggestion, '')
  assert.equal(controller.state.loading, false)
})

test('把去空格后的方向、对方消息、目标与私密限制交给 generate，并显示建议', async () => {
  const pending = deferred<string>()
  let captured: Brief | undefined
  const controller = createController({
    generate: (brief) => {
      captured = brief
      return pending.promise
    },
  })
  controller.state.mode = 'negotiation'
  controller.state.incoming = ' 还能便宜点吗？ '
  controller.state.goal = ' 守住预算 '
  controller.state.limits = ' 最高 5400 元 '

  const running = controller.generate()
  assert.equal(controller.state.loading, true)
  assert.deepEqual(captured, {
    mode: 'negotiation',
    goal: '守住预算',
    limits: '最高 5400 元',
    incoming: '还能便宜点吗？',
  })

  pending.resolve(' 好的，我再帮你确认一下。 ')
  await running
  assert.equal(controller.state.suggestion, '好的，我再帮你确认一下。')
  assert.equal(controller.state.error, '')
  assert.equal(controller.state.loading, false)
})

test('作用域变化清空全部状态，并丢弃旧作用域迟到的成功结果与失败结果', async () => {
  const first = deferred<string>()
  const second = deferred<string>()
  let calls = 0
  const controller = createController({
    generate: () => {
      calls += 1
      return calls === 1 ? first.promise : second.promise
    },
  })
  controller.setScope('chat-a')
  controller.state.mode = 'service'
  controller.state.incoming = '旧会话消息'
  controller.state.goal = '旧目标'
  controller.state.limits = '旧限制'
  const firstRun = controller.generate()
  assert.equal(controller.state.loading, true)

  controller.setScope('chat-b')
  assert.equal(controller.state.mode, 'auto')
  assert.equal(controller.state.incoming, '')
  assert.equal(controller.state.goal, '')
  assert.equal(controller.state.limits, '')
  assert.equal(controller.state.suggestion, '')
  assert.equal(controller.state.error, '')
  assert.equal(controller.state.copyStatus, '')
  assert.equal(controller.state.loading, false)

  controller.state.incoming = '新会话消息'
  const secondRun = controller.generate()
  first.resolve('旧请求的建议')
  await firstRun
  assert.equal(controller.state.suggestion, '')
  assert.equal(controller.state.loading, true)

  second.resolve('新会话的建议')
  await secondRun
  assert.equal(controller.state.suggestion, '新会话的建议')
  assert.equal(controller.state.loading, false)

  controller.setScope('chat-b')
  assert.equal(controller.state.incoming, '新会话消息')

  const lateFailure = deferred<string>()
  const third = createController({ generate: () => lateFailure.promise })
  third.setScope('chat-c')
  third.state.incoming = '消息'
  const thirdRun = third.generate()
  third.setScope('chat-d')
  lateFailure.reject(new Error('旧请求失败'))
  await thirdRun
  assert.equal(third.state.error, '')
  assert.equal(third.state.loading, false)
})

test('生成失败时只显示对应的恢复操作，没有详情时才提示稍后重试', async () => {
  for (const detail of [
    '尚未配置可用的默认模型，请先在设置中完成模型配置后重试。',
    '历史记录已变化，请重新预览。',
    '生成未完成，请检查模型连接后重试。',
    '  ',
  ]) {
    const controller = createController({
      generate: async () => {
        throw new Error(detail)
      },
    })
    controller.state.incoming = '明天方便吗？'
    await controller.generate()
    assert.equal(controller.state.error, detail.trim() || '生成建议失败，请稍后重试')
    assert.equal(controller.state.loading, false)
    assert.equal(controller.state.suggestion, '')
    controller.dispose()
  }
})

test('生成失败与空返回都给出中文错误并复位 loading', async () => {
  const failing = createController({
    generate: async () => {
      throw new Error('network down')
    },
  })
  failing.state.incoming = '在吗'
  await failing.generate()
  assert.equal(failing.state.error, 'network down')
  assert.equal(failing.state.suggestion, '')
  assert.equal(failing.state.loading, false)

  const empty = createController({ generate: async () => '   ' })
  empty.state.incoming = '在吗'
  await empty.generate()
  assert.equal(empty.state.error, '没有生成可用的建议，请调整内容后重试')
  assert.equal(empty.state.suggestion, '')
  assert.equal(empty.state.loading, false)
})

test('授权核对拒绝或抛错时清除建议，不提示手动绕过核对', async () => {
  for (const throws of [false, true]) {
    let writes = 0
    const controller = createController({
      generate: async () => '待核对的建议',
      beforeCopy: async () => {
        if (throws) throw new Error('private diagnostic')
        return false
      },
      copy: async () => {
        writes += 1
      },
    })
    controller.state.incoming = '明天方便吗？'
    await controller.generate()
    await controller.copySuggestion()
    assert.equal(writes, 0)
    assert.equal(controller.state.suggestion, '')
    assert.match(controller.state.error, /重新预览/)
    assert.doesNotMatch(controller.state.error, /手动|private diagnostic/)
    controller.dispose()
  }
})

test('旧授权核对失败不会撤销新生成的同文建议', async () => {
  const check = deferred<boolean>()
  let writes = 0
  const controller = createController({
    generate: async () => '相同建议',
    beforeCopy: () => check.promise,
    copy: async () => {
      writes += 1
    },
  })
  controller.state.incoming = '明天方便吗？'
  await controller.generate()
  const previous = controller.copySuggestion()
  await controller.generate()
  check.reject(new Error('private diagnostic'))
  await previous
  assert.equal(writes, 0)
  assert.equal(controller.state.suggestion, '相同建议')
  assert.equal(controller.state.error, '')
  controller.dispose()
})

test('复制建议给出成功与失败反馈，复制期间建议被替换时忽略旧结果', async () => {
  let copied = ''
  const ok = createController({
    generate: async () => '建议内容',
    copy: async (text) => {
      copied = text
    },
  })
  ok.state.incoming = '在吗'
  await ok.generate()
  await ok.copySuggestion()
  assert.equal(copied, '建议内容')
  assert.equal(ok.state.copyStatus, '已复制建议，请自行确认后发送')
  assert.equal(ok.state.error, '')

  const denied = createController({
    generate: async () => '建议内容',
    copy: async () => {
      throw new Error('denied')
    },
  })
  denied.state.incoming = '在吗'
  await denied.generate()
  await denied.copySuggestion()
  assert.equal(denied.state.copyStatus, '')
  assert.equal(denied.state.error, '复制失败，请手动选中建议文本复制')
  assert.ok(denied.state.suggestion)

  const none = createController()
  await none.copySuggestion()
  assert.equal(none.state.error, '暂无可复制的建议')

  const pendingCopy = deferred<void>()
  const race = createController({
    generate: async () => '旧建议',
    copy: () => pendingCopy.promise,
  })
  race.state.incoming = '在吗'
  await race.generate()
  const copying = race.copySuggestion()
  race.setScope('chat-next')
  pendingCopy.resolve()
  await copying
  assert.equal(race.state.copyStatus, '')
})

test('模板保留了三个输入、方向选择、错误反馈与手动复制入口', () => {
  const templateMatch = panelSource.match(/<template>([\s\S]*)<\/template>/)
  assert.ok(templateMatch, 'CommunicationPanel.vue 缺少模板')
  const template = templateMatch[1]
  for (const binding of [
    'v-model="state.incoming"',
    'v-model="state.goal"',
    'v-model="state.limits"',
    ':value="state.suggestion"',
    'controller.generate()',
    'controller.copySuggestion()',
    ':disabled="!state.suggestion"',
    'role="alert"',
    'role="status"',
  ]) {
    assert.ok(template.includes(binding), `模板缺少绑定：${binding}`)
  }
  const setupMatch = panelSource.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)
  assert.ok(setupMatch, 'CommunicationPanel.vue 缺少 setup 脚本')
  assert.match(setupMatch[1], /scopeId:\s*string/)
  assert.match(setupMatch[1], /generate:\s*\(brief:\s*Brief\)\s*=>\s*Promise<string>/)
})
