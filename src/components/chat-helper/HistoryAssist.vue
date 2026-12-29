<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useDataService, useMessageService } from '@/services'
import { loadSessionHistoryPreview } from '../../services/chat-helper/history-source'
import { confirmSelection, refreshSelection, type ReadyPreview } from '../../services/chat-helper/selection-context'
import { observeSelected, type ApprovedContext } from '../../services/chat-helper/context-draft'
import { makeLocalPreview } from '../../services/chat-helper/preview'
import { buildStyleHints } from '../../services/chat-helper/style-hints'
import { parsePastedConversation, PastedConversationError } from '../../services/chat-helper/pasted-conversation'
import { selectHistory } from '../../services/chat-helper/history'
import HistoryScopePicker from './HistoryScopePicker.vue'
import HistoryPreview from './HistoryPreview.vue'

const props = defineProps<{ sessionId: string; limits: string }>()
const emit = defineEmits<{ invalidate: []; identity: [] }>()
const services = { data: useDataService(), messages: useMessageService() }
const members = shallowRef<{ id: string; label: string }[]>([])
const source = ref<'none' | 'session' | 'paste'>('none')
const pasted = ref('')
const meId = ref('')
const otherId = ref('')
const pending = ref(false)
const error = ref('')
const snapshot = shallowRef<ReadyPreview>()
const ids = ref<number[]>([])
const useStyle = ref(false)
const observations = shallowRef<Awaited<ReturnType<typeof observeSelected>>>([])
let revision = 0
let analysis: AbortController | undefined
const rows = computed(() => snapshot.value?.selection.messages ?? [])
const otherCount = computed(() => rows.value.filter((row) => row.role === 'other' && ids.value.includes(row.messageId)).length)
const hints = computed(() => snapshot.value ? buildStyleHints(makeLocalPreview(confirmSelection(snapshot.value, [], false).input).style) : [])

function invalidate() {
  revision++
  analysis?.abort()
  pending.value = false
  observations.value = []
  error.value = ''
  emit('invalidate')
}
function clearPreview() {
  invalidate()
  snapshot.value = undefined
  ids.value = []
  useStyle.value = false
}
function changePair() {
  clearPreview()
  emit('identity')
}
watch([meId, otherId], changePair, { flush: 'sync' })
watch(pasted, clearPreview, { flush: 'sync' })
watch(() => props.limits, invalidate, { flush: 'sync' })
watch([ids, useStyle], invalidate, { flush: 'sync' })
onBeforeUnmount(() => { revision++; analysis?.abort() })

async function switchSource(next: 'none' | 'session' | 'paste') {
  source.value = next
  meId.value = otherId.value = pasted.value = ''
  members.value = []
  changePair()
  if (next !== 'session') return
  const ticket = revision
  pending.value = true
  try {
    const all = await services.data.getMembers(props.sessionId)
    if (ticket !== revision) return
    members.value = all.flatMap((member) => {
      const id = String(member.platformId ?? '').trim()
      const label = member.groupNickname?.trim() || member.accountName?.trim() || id
      return id ? [{ id, label }] : []
    })
  } catch {
    if (ticket === revision) error.value = '无法读取本机会话成员。'
  } finally { if (ticket === revision) pending.value = false }
}
async function readPair(): Promise<ReadyPreview> {
  if (source.value === 'paste') {
    const input = parsePastedConversation(pasted.value, 'pasted:' + props.sessionId)
    return { status: 'ready', sessionId: input.sessionId, meId: 'self', otherId: 'peer',
      selection: selectHistory({ ...input, recentLimit: 100 }) }
  }
  if (source.value !== 'session' || !meId.value || !otherId.value) throw new Error()
  const result = await loadSessionHistoryPreview({ sessionId: props.sessionId, meId: meId.value, otherId: otherId.value }, services)
  if (result.status !== 'ready' || result.meId !== meId.value || result.otherId !== otherId.value) throw new Error()
  return result
}
async function previewLocal() {
  clearPreview()
  const ticket = revision
  pending.value = true
  try {
    const result = await readPair()
    if (ticket !== revision) return
    snapshot.value = result
    if (!result.selection.messages.length) error.value = '未找到双方可引用的消息。'
  } catch (cause) {
    if (ticket === revision) error.value = cause instanceof PastedConversationError ? cause.message : '预览失败，请核对双方身份后重试。'
  } finally { if (ticket === revision) pending.value = false }
}
async function approved(): Promise<ApprovedContext | undefined> {
  if (!snapshot.value || (!ids.value.length && !useStyle.value)) return undefined
  const ticket = revision
  const value = confirmSelection(snapshot.value, ids.value, useStyle.value)
  const latest = await readPair()
  if (ticket !== revision) throw new Error('选择已发生变化，请重新生成。')
  return refreshSelection(value, latest)
}
defineExpose({ approved })
async function analyze() {
  if (otherCount.value < 2 || pending.value) return
  invalidate()
  const ticket = revision
  const controller = new AbortController()
  analysis = controller
  pending.value = true
  try {
    const context = await approved()
    if (!context || ticket !== revision) return
    const { completeDraft } = await import('../../services/chat-helper/draft-client')
    if (ticket !== revision || controller.signal.aborted) return
    const result = await observeSelected(context, completeDraft, controller.signal, props.limits)
    if (ticket !== revision) return
    refreshSelection(context, await readPair())
    if (ticket !== revision) return
    observations.value = result
    if (!result.length) error.value = '没有可由两条不同原文支持的观察。'
  } catch {
    if (ticket === revision) error.value = '本次分析未完成，请检查模型和所选消息后重试。'
  } finally { if (ticket === revision) pending.value = false }
}
</script>

<template>
  <div class="space-y-2 px-3 py-2 text-sm">
    <div class="flex flex-wrap gap-3 text-primary-600">
      <button type="button" @click="switchSource('session')">选择会话记录</button>
      <button type="button" @click="switchSource('paste')">粘贴双方对话</button>
      <button v-if="source !== 'none'" type="button" @click="switchSource('none')">清除背景</button>
    </div>
    <HistoryScopePicker v-if="source === 'session'" v-model:me-id="meId" v-model:other-id="otherId" :members="members" :busy="pending" :selected-count="ids.length" @preview="previewLocal" />
    <template v-if="source === 'paste'">
      <textarea v-model="pasted" class="w-full rounded-lg border p-2 dark:bg-transparent" rows="4" aria-label="双方对话" placeholder="每行以 我： 或 对方： 开头，预览最近 100 条" />
      <button type="button" class="text-primary-600" @click="previewLocal">本机预览</button>
    </template>
    <template v-if="snapshot">
      <HistoryPreview :rows="rows" :selected-ids="ids" :busy="pending" @change="ids = [...$event]" />
      <label v-if="hints.length" class="block"><input v-model="useStyle" type="checkbox" /> 仅参考我的表达习惯：{{ hints.join('，') }}</label>
      <p class="text-xs text-gray-500">生成回复将附带勾选的 {{ ids.length }} 条原文。分析只发送勾选的对方发言，原文中的个人信息不会自动删除。</p>
      <button type="button" :disabled="pending || otherCount < 2" class="text-primary-600 disabled:opacity-50" @click="analyze">分析对方的 {{ otherCount }} 条发言（至少两条）</button>
      <div v-for="item in observations" :key="item.summary" class="rounded-lg bg-gray-50 p-2 dark:bg-white/5">
        <strong>沟通倾向推测：</strong>{{ item.summary }}
        <blockquote v-for="cite in item.citations" :key="cite.messageId" class="mt-1 whitespace-pre-wrap break-words text-xs">#{{ cite.messageId }} {{ cite.quote }}</blockquote>
      </div>
    </template>
    <p v-if="error" role="alert">{{ error }}</p>
  </div>
</template>
