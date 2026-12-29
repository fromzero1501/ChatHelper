<script setup lang="ts">
import { computed, onBeforeUnmount, onDeactivated, ref, watch } from 'vue'
import { createReplySession } from '../../services/chat-helper/reply'
import CommunicationPanel from './CommunicationPanel.vue'

const props = defineProps<{ sessionId: string; conversationId?: string | number | null }>()
const scope = computed(() => JSON.stringify([props.sessionId, props.conversationId ?? null]))
const open = ref(false)
const session = createReplySession(async (request) => {
  const { completeDraft } = await import('../../services/chat-helper/draft-client')
  if (request.signal.aborted) throw new Error('Cancelled')
  return completeDraft(request)
})

function close() {
  session.reset()
  open.value = false
}

function toggle() {
  if (open.value) close()
  else open.value = true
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
      <CommunicationPanel :scope-id="scope" :generate="session.generate" />
    </section>
  </div>
</template>
