import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compileFunction } from 'node:vm'
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript'
import * as vue from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import { renderToString } from 'vue/server-renderer'
import { hasInlineQuote } from '../../services/chat-helper/preview.ts'

// 可见回归护栏：
// 1. 组件默认选中记录或私自保存勾选 → 用户未确认的消息被预览或外发，父级受控状态失效。
// 2. 勾选、取消勾选、取消选择未按父级 selectedIds 计算，或 busy 期间仍可修改 → 勾选状态与父级不一致、误选。
// 3. 重复或已不存在的选中 ID 被计入数量 → 显示条数与可见勾选不一致。
// 4. 不区分双方、缺少已选数量与取消选择入口、长消息被截断或缺暗色样式 → 误读消息、内容看不全。
// 5. 组件自动触发 change 或自动外发 → 未经用户逐条勾选就外泄聊天记录。

interface PreviewRow {
  messageId: number
  role: 'me' | 'other'
  content: string
}

interface PreviewModule {
  roleLabels: Record<PreviewRow['role'], string>
  getSelectedRowIds: (rows: readonly PreviewRow[], selectedIds: readonly number[]) => number[]
  toggleRowSelection: (
    rows: readonly PreviewRow[],
    selectedIds: readonly number[],
    messageId: number,
    checked: boolean
  ) => number[]
  resolveRowSelection: (
    rows: readonly PreviewRow[],
    selectedIds: readonly number[],
    messageId: number,
    checked: boolean,
    busy: boolean
  ) => number[] | null
  resolveClearSelection: (rows: readonly PreviewRow[], selectedIds: readonly number[], busy: boolean) => number[] | null
}

const source = readFileSync(new URL('./HistoryPreview.vue', import.meta.url), 'utf8')
const scriptMatch = source.match(/<script lang="ts">\n([\s\S]*?)<\/script>/)
assert.ok(scriptMatch, 'HistoryPreview.vue 缺少可执行的逻辑脚本块')
const setupMatch = source.match(/<script setup lang="ts">\n([\s\S]*?)<\/script>/)
assert.ok(setupMatch, 'HistoryPreview.vue 缺少 setup 脚本块')
const templateMatch = source.match(/<template>\n([\s\S]*?)<\/template>/)
assert.ok(templateMatch, 'HistoryPreview.vue 缺少模板')
const setup = setupMatch[1]
const template = templateMatch[1]
const { descriptor } = parse(source, { filename: 'HistoryPreview.vue' })
const compiled = compileScript(descriptor, { id: 'history-preview', inlineTemplate: true })
const { outputText } = transpileModule(compiled.content, {
  compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 },
})
const previewModule = {} as PreviewModule & { default: vue.Component }
const loadPreview = compileFunction(outputText, ['exports', 'require'])
loadPreview(previewModule, (name: string) => {
  if (name === 'vue') return vue
  if (name === '../../services/chat-helper/preview') return { hasInlineQuote }
  throw new Error(`Unexpected preview import: ${name}`)
})
const { roleLabels, getSelectedRowIds, toggleRowSelection, resolveRowSelection, resolveClearSelection } = previewModule

const rows: PreviewRow[] = [
  { messageId: 101, role: 'me', content: '你好' },
  { messageId: 102, role: 'other', content: '在吗？' },
  { messageId: 103, role: 'me', content: '很长的消息'.repeat(80) },
]

test('预览区分回复关系和正文引用，普通消息不提示', async () => {
  for (const [content, hasReply, expected] of [
    ['收到，明天见', true, '这条消息是回复'],
    ['收到，明天见', false, ''],
    ['> 早上好', false, '可能含引用'],
    ['> 早上好', true, '可能含引用'],
  ] as const) {
    const row = { messageId: 71, role: 'other', content, hasReply }
    const html = await renderToString(vue.h(previewModule.default, { rows: [row], selectedIds: [], busy: false }))
    assert.equal(html.split('不用于人物分析').length - 1, expected ? 1 : 0, content)
    if (expected) assert.ok(html.includes(expected))
  }
})

test('选中状态只来自父级 selectedIds：过滤失效与重复 ID 并按记录顺序计数', () => {
  assert.deepEqual(getSelectedRowIds(rows, []), [])
  assert.deepEqual(getSelectedRowIds(rows, [103, 999, 101, 101]), [101, 103])
  assert.deepEqual(getSelectedRowIds(rows, [999, 1000]), [])
})

test('勾选与取消勾选在 busy、未知记录或状态不变时不发出变更，并保持记录顺序', () => {
  assert.deepEqual(toggleRowSelection(rows, [], 101, true), [101])
  assert.deepEqual(toggleRowSelection(rows, [102], 101, true), [101, 102])
  assert.deepEqual(toggleRowSelection(rows, [101, 102], 101, false), [102])
  assert.deepEqual(toggleRowSelection(rows, [999], 102, true), [102])

  const cases = [
    { selectedIds: [], messageId: 101, checked: true, busy: false, expected: [101] },
    { selectedIds: [101], messageId: 101, checked: false, busy: false, expected: [] },
    { selectedIds: [101], messageId: 102, checked: true, busy: false, expected: [101, 102] },
    { selectedIds: [101, 102], messageId: 102, checked: false, busy: false, expected: [101] },
    { selectedIds: [999], messageId: 102, checked: true, busy: false, expected: [102] },
    { selectedIds: [101], messageId: 101, checked: true, busy: false, expected: null },
    { selectedIds: [], messageId: 999, checked: true, busy: false, expected: null },
    { selectedIds: [], messageId: 101, checked: true, busy: true, expected: null },
    { selectedIds: [101], messageId: 101, checked: false, busy: true, expected: null },
  ]
  for (const item of cases) {
    assert.deepEqual(
      resolveRowSelection(rows, item.selectedIds, item.messageId, item.checked, item.busy),
      item.expected,
      `selected=${item.selectedIds.join(',')} message=${item.messageId} checked=${item.checked} busy=${item.busy}`
    )
  }
})

test('取消选择仅在非 busy 且确有可见选中记录时清空', () => {
  assert.deepEqual(resolveClearSelection(rows, [101], false), [])
  assert.deepEqual(resolveClearSelection(rows, [101, 102], false), [])
  assert.equal(resolveClearSelection(rows, [], false), null)
  assert.equal(resolveClearSelection(rows, [999], false), null)
  assert.equal(resolveClearSelection(rows, [101], true), null)
  assert.deepEqual(roleLabels, { me: '我', other: '对方' })
})

test('组件纯受控：逐条勾选绑定父级状态，区分双方并展示计数、取消选择、长消息与暗色样式，不自动外发', () => {
  assert.doesNotMatch(source, /\bwatch\s*\(/)
  assert.doesNotMatch(source, /\bonMounted\s*\(/)
  assert.doesNotMatch(source, /\bonBeforeMount\s*\(/)
  assert.doesNotMatch(source, /\b(v-model|fetch\s*\(|axios|XMLHttpRequest|sendBeacon)\b/)
  assert.doesNotMatch(template, /emit\s*\(/)
  assert.equal((setup.match(/emit\('change'/g) ?? []).length, 2)
  assert.match(template, /v-for="\(row, index\) in props\.rows"/)
  assert.match(template, /:checked="checkedIds\.has\(row\.messageId\)"/)
  assert.match(template, /:disabled="props\.busy"/)
  assert.match(template, /@change="handleRowToggle\(row\.messageId, \$event\)"/)
  assert.match(template, /@click="clearSelection"/)
  assert.match(template, /:disabled="clearDisabled"/)
  assert.match(template, /roleLabels\[row\.role\]/)
  assert.match(template, /取消选择/)
  assert.match(template, /已选：\{\{ selectedCount \}\} 条（共 \{\{ props\.rows\.length \}\} 条）/)
  assert.match(template, /不会自动发送或上传/)
  assert.match(template, /aria-label="聊天记录预览"/)
  assert.match(template, /whitespace-pre-wrap break-words \[overflow-wrap:anywhere\]/)
  assert.match(template, /dark:/)
  assert.doesNotMatch(template, /\schecked(?=[\s>])/)
})
