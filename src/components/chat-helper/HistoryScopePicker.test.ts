import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test, { before } from 'node:test'

// 可见回归护栏：
// 1. 重名成员选项缺少稳定 ID → 无法区分同名的人，可能把消息交给错误对象。
// 2. 允许或未能阻止选择同一个人、未选全、成员已不在当前会话、busy 时仍触发预览 → 预览错人。
// 3. 组件私自保存选择、自动猜测默认对象或自动触发预览 → 父级受控状态失效或误预览。
// 4. 界面缺少“本机预览”、记录数、错误反馈或“不上传”提示。

interface ScopeMember {
  id: string
  label: string
}

interface ScopeOption {
  id: string
  displayName: string
}

interface ScopeModule {
  getScopeOptions: (members: readonly ScopeMember[]) => ScopeOption[]
  getScopeIssue: (members: readonly ScopeMember[], meId: string, otherId: string) => string
  canPreviewScope: (scope: { members: readonly ScopeMember[]; meId: string; otherId: string; busy: boolean }) => boolean
  resolveMemberSelection: (id: string, oppositeId: string, busy: boolean) => string | null
}

const source = readFileSync(new URL('./HistoryScopePicker.vue', import.meta.url), 'utf8')
const scriptMatch = source.match(/<script lang="ts">\r?\n([\s\S]*?)<\/script>/)
assert.ok(scriptMatch, 'HistoryScopePicker.vue 缺少可执行的逻辑脚本块')
const setupMatch = source.match(/<script setup lang="ts">\r?\n([\s\S]*?)<\/script>/)
assert.ok(setupMatch, 'HistoryScopePicker.vue 缺少 setup 脚本块')
const templateMatch = source.match(/<template>\r?\n([\s\S]*?)<\/template>/)
assert.ok(templateMatch, 'HistoryScopePicker.vue 缺少模板')
const template = templateMatch[1]
const stripped = stripTypeScriptTypes(scriptMatch[1], { mode: 'strip' })
let getScopeOptions: ScopeModule['getScopeOptions']
let getScopeIssue: ScopeModule['getScopeIssue']
let canPreviewScope: ScopeModule['canPreviewScope']
let resolveMemberSelection: ScopeModule['resolveMemberSelection']
before(async () => {
  const url = `data:text/javascript;base64,${Buffer.from(stripped).toString('base64')}`
  ;({ getScopeOptions, getScopeIssue, canPreviewScope, resolveMemberSelection } = (await import(url)) as ScopeModule)
})

const members: ScopeMember[] = [
  { id: 'u1', label: '张三' },
  { id: 'u2', label: '张三' },
  { id: 'u3', label: '李四' },
  { id: 'u4', label: '  张三  ' },
  { id: 'u5', label: '   ' },
]

test('重名成员全部显示稳定 ID，不重名时不加噪音，空名回退到 ID', () => {
  const options = getScopeOptions(members)
  const byId = new Map(options.map((option) => [option.id, option.displayName]))
  assert.equal(byId.get('u1'), '张三（ID：u1）')
  assert.equal(byId.get('u2'), '张三（ID：u2）')
  assert.equal(byId.get('u4'), '张三（ID：u4）')
  assert.equal(byId.get('u3'), '李四')
  assert.equal(byId.get('u5'), 'ID：u5')

  const reversed = getScopeOptions([...members].reverse())
  for (const option of reversed) assert.equal(option.displayName, byId.get(option.id))
})

test('禁止选择同一个人，未选全、成员不在当前会话或 busy 时都不能预览', () => {
  assert.equal(getScopeIssue(members, '', ''), 'missing')
  assert.equal(getScopeIssue(members, 'u3', ''), 'missing')
  assert.equal(getScopeIssue(members, 'u1', 'u1'), 'same')
  assert.equal(getScopeIssue(members, 'u1', 'ghost'), 'unknown')
  assert.equal(getScopeIssue(members, 'ghost', 'u1'), 'unknown')
  assert.equal(getScopeIssue(members, 'u1', 'u3'), '')

  const cases = [
    { meId: '', otherId: '', busy: false, expected: false },
    { meId: 'u1', otherId: 'u1', busy: false, expected: false },
    { meId: 'u1', otherId: 'ghost', busy: false, expected: false },
    { meId: 'u1', otherId: 'u3', busy: true, expected: false },
    { meId: 'u1', otherId: 'u3', busy: false, expected: true },
  ]
  for (const item of cases) {
    assert.equal(
      canPreviewScope({ members, meId: item.meId, otherId: item.otherId, busy: item.busy }),
      item.expected,
      `me=${item.meId} other=${item.otherId} busy=${item.busy}`
    )
  }
})

test('选择事件不猜默认值，并拒绝同人、空值与 busy 期间的修改', () => {
  assert.equal(resolveMemberSelection('u1', 'u3', false), 'u1')
  assert.equal(resolveMemberSelection('u3', 'u3', false), null)
  assert.equal(resolveMemberSelection('', 'u3', false), null)
  assert.equal(resolveMemberSelection('u1', 'u3', true), null)
})

test('组件是纯受控的：无本地选择状态、无自动预览、不同人时可手动预览并显示记录数', () => {
  assert.doesNotMatch(source, /\bwatch\s*\(/)
  assert.doesNotMatch(source, /\bonMounted\s*\(/)
  assert.doesNotMatch(source, /\bv-model\b/)
  assert.doesNotMatch(template, /emit\s*\(/)
  assert.equal((setupMatch[1].match(/emit\('preview'\)/g) ?? []).length, 1)
  assert.match(template, /:value="props\.meId"/)
  assert.match(template, /:value="props\.otherId"/)
  assert.match(template, /:disabled="props\.busy"/)
  assert.match(template, /@change="selectMe"/)
  assert.match(template, /@change="selectOther"/)
  assert.match(template, /请选择我/)
  assert.match(template, /请选择对方/)
  assert.match(template, /:disabled="option\.id === props\.otherId"/)
  assert.match(template, /:disabled="option\.id === props\.meId"/)
  assert.match(template, /@click="requestPreview"/)
  assert.match(template, /本机预览/)
  assert.match(template, /已选聊天记录：\{\{ props\.selectedCount \}\} 条/)
  assert.match(setupMatch[1], /不会自动上传/)
  assert.match(template, /role="alert"/)
})
