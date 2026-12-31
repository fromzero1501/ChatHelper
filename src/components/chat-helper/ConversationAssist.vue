<script setup lang="ts">
import { computed, onBeforeUnmount, onDeactivated, ref, watch } from 'vue'
import { createReplySession } from '../../services/chat-helper/reply'
import CommunicationPanel from './CommunicationPanel.vue'
import HistoryAssist from './HistoryAssist.vue'
import { draftWithHistory } from '../../services/chat-helper/context-draft'
import type { ApprovedContext } from '../../services/chat-helper/context-draft'
import { canCopySelection } from '../../services/chat-helper/selection-context'
import type { Brief } from '../../services/chat-helper/brief'

const props = defineProps<{ sessionId: string; conversationId?: string | number | null }>()
const scope = computed(() => JSON.stringify([props.sessionId, props.conversationId ?? null]))
const open = ref(false)
const session = createReplySession(async (request) => {
  const { completeDraft } = await import('../../services/chat-helper/draft-client')
  if (request.signal.aborted) throw new Error('Cancelled')
  return completeDraft(request)
})

const history = ref<InstanceType<typeof HistoryAssist>>()
const identity = ref(0)
const limits = ref('')
const panel = ref<InstanceType<typeof CommunicationPanel>>()
let epoch = 0
let draftContext: ApprovedContext | undefined
let draftEpoch = -1

function beforeCopy() {
  const version = draftEpoch
  return canCopySelection(draftContext, async () => history.value?.approved(), () => version === epoch && version === draftEpoch)
}
function invalidate() {
  epoch++
  draftContext = undefined
  draftEpoch = -1
  session.reset()
  panel.value?.invalidateDraft()
}
function changeIdentity() {
  limits.value = ''
  invalidate()
  identity.value++
}
function edited(value: string) {
  limits.value = value
  epoch++
  draftContext = undefined
  draftEpoch = -1
  session.reset()
}
async function generate(brief: Brief) {
  const ticket = epoch
  let context
  try { context = await history.value?.approved() } catch { throw new Error('历史记录已变化，请重新预览。') }
  if (ticket !== epoch) throw new Error('会话已切换。')
  if (brief.limits !== undefined && brief.limits.trim() !== limits.value.trim()) throw new Error('条件已变化，请重新生成。')
  const draft = await session.generate(brief, context ? (value, signal) => draftWithHistory(value, signal, context) : undefined)
  if (context) {
    try {
      const fresh = await history.value?.approved()
      if (!fresh || ticket !== epoch) throw new Error()
    } catch {
      throw new Error('历史记录已变化，请重新预览。')
    }
  }
  if (ticket !== epoch) throw new Error('条件已变化，请重新生成。')
  draftContext = context
  draftEpoch = ticket
  return draft
}
function close() {
  limits.value = ''
  epoch++
  draftContext = undefined
  draftEpoch = -1
  session.reset()
  open.value = false
}

function toggle() {
  if (!open.value) {
    open.value = true
    return
  }
  if (history.value?.confirmClose() === false) return
  close()
}

watch(scope, close, { flush: 'sync' })
onBeforeUnmount(close)
onDeactivated(close)
</script>

<template>
  <div v-if="sessionId" class="mb-2">
    <button
      type="button"
      class="inline-flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm font-medium text-primary-700 hover:bg-primary-50 focus-visible:outline-2 dark:text-primary-300 dark:hover:bg-white/5"
      :aria-expanded="open"
      @click="toggle"
    >
      <span aria-hidden="true">{{ open ? '−' : '+' }}</span>
      {{ open ? '收起并清空建议' : '帮我回复' }}
    </button>
    <section v-if="open" :key="scope" aria-label="帮我回复" class="max-h-[min(55vh,38rem)] overflow-y-auto">
      <p class="px-3 pt-2 text-xs leading-5 text-gray-500 dark:text-gray-400">
        生成时会将对方消息和沟通目标提交给当前模型。私密限制仅在本机检查，不会自动发送回复。
      </p>
      <HistoryAssist
        ref="history"
        :session-id="props.sessionId"
        :limits="limits"
        :has-reply-input="() => panel?.hasInput() ?? false"
        @identity="changeIdentity"
        @invalidate="invalidate"
      />
      <CommunicationPanel @cancel="invalidate" ref="panel" :key="identity" :scope-id="scope" :generate="generate" :before-copy="beforeCopy" @edited="edited" />
    </section>
  </div>
</template>
