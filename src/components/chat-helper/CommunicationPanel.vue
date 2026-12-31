<script lang="ts">
import type { Brief, Mode } from '@/services/chat-helper/brief'

export const COMMUNICATION_MODES: readonly Mode[] = ['auto', 'relationship', 'negotiation', 'service']

export interface CommunicationPanelState {
  mode: Mode
  incoming: string
  goal: string
  limits: string
  suggestion: string
  error: string
  copyStatus: string
  loading: boolean
}

export interface CommunicationPanelOptions {
  beforeCopy?: () => Promise<boolean>
  wrapState?: (state: CommunicationPanelState) => CommunicationPanelState
  prepare: (brief: Brief) => unknown
  generate: (brief: Brief) => Promise<string>
  copy: (text: string) => Promise<void>
}

export function createCommunicationPanelController(options: CommunicationPanelOptions) {
  const initialState: CommunicationPanelState = {
    mode: 'auto',
    incoming: '',
    goal: '',
    limits: '',
    suggestion: '',
    error: '',
    copyStatus: '',
    loading: false,
  }
  const state: CommunicationPanelState = options.wrapState?.(initialState) ?? initialState
  let requestId = 0
  let copyingVersion: number | undefined
  let currentScope: string | null = null

  function setScope(scopeId: string) {
    if (currentScope === scopeId) return
    currentScope = scopeId
    requestId += 1
    state.mode = 'auto'
    state.incoming = ''
    state.goal = ''
    state.limits = ''
    state.suggestion = ''
    state.error = ''
    state.copyStatus = ''
    state.loading = false
  }

  function invalidateDraft() {
    requestId++
    state.suggestion = ''
    state.error = ''
    state.copyStatus = ''
    state.loading = false
  }

  async function generate(variant?: Brief['variant']) {
    if (state.loading) return
    const id = ++requestId
    state.suggestion = ''
    state.error = ''
    state.copyStatus = ''
    const brief: Brief = {
      ...(variant ? { variant } : {}),
      mode: state.mode,
      goal: state.goal.trim(),
      limits: state.limits.trim(),
      incoming: state.incoming.trim(),
    }
    try {
      options.prepare(brief)
    } catch (error) {
      const detail = error instanceof Error ? error.message.trim() : ''
      state.error = detail || '请先填写对方的消息'
      return
    }
    state.loading = true
    try {
      const reply = await options.generate(brief)
      if (id !== requestId) return
      const text = typeof reply === 'string' ? reply.trim() : ''
      if (!text) {
        state.suggestion = ''
        state.error = '没有生成可用的建议，请调整内容后重试'
        return
      }
      state.suggestion = text
    } catch (error) {
      if (id !== requestId) return
      state.error = (error instanceof Error && error.message.trim()) || '生成建议失败，请稍后重试'
    } finally {
      if (id === requestId) state.loading = false
    }
  }

  async function copySuggestion() {
    const version = requestId
    const text = state.suggestion
    if (!text) {
      state.copyStatus = ''
      state.error = '暂无可复制的建议'
      return
    }
    if (copyingVersion === version) return
    copyingVersion = version
    try {
      if (options.beforeCopy) {
        let allowed = false
        try {
          allowed = await options.beforeCopy()
        } catch {
          // A failed authorization check must never suggest copying manually.
        }
        if (version !== requestId || state.suggestion !== text) return
        if (!allowed) {
          invalidateDraft()
          state.error = '历史记录已变化或暂时无法核对，请重新预览并生成。'
          return
        }
      }
      await options.copy(text)
      if (version !== requestId || state.suggestion !== text) return
      state.copyStatus = '已复制建议，请自行确认后发送'
      state.error = ''
    } catch {
      if (version !== requestId || state.suggestion !== text) return
      state.copyStatus = ''
      state.error = '复制失败，请手动选中建议文本复制'
    } finally {
      if (copyingVersion === version) copyingVersion = undefined
    }
  }

  function dispose() {
    requestId += 1
  }

  return { state, invalidateDraft, setScope, generate, copySuggestion, dispose }
}
</script>

<script setup lang="ts">
import TradeCheck from './TradeCheck.vue'
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { expertLabels, prepareBrief } from '@/services/chat-helper/brief'

const props = defineProps<{
  beforeCopy?: () => Promise<boolean>
  scopeId: string
  generate: (brief: Brief) => Promise<string>
}>()

const controller = createCommunicationPanelController({
  beforeCopy: () => props.beforeCopy?.() ?? Promise.resolve(true),
  wrapState: (initial) => reactive(initial),
  prepare: prepareBrief,
  generate: (brief) => props.generate(brief),
  copy: (text) => navigator.clipboard.writeText(text),
})
const state = controller.state
const trade = ref<InstanceType<typeof TradeCheck>>()
const showsTrade = (mode: Mode) => mode === 'negotiation' || mode === 'auto'

const expertOptions = computed(() =>
  COMMUNICATION_MODES.map((mode) => ({ value: mode, label: expertLabels[mode] }))
)

watch(
  () => props.scopeId,
  (scopeId) => controller.setScope(scopeId),
  { immediate: true }
)

onBeforeUnmount(() => controller.dispose())

function selectMode(mode: Mode) {
  if (!showsTrade(mode) && trade.value?.confirmDiscard() === false) return
  state.mode = mode
}

const emit = defineEmits<{ edited: [limits: string]; cancel: [] }>()
watch(
  () => [state.incoming, state.goal, state.mode, state.limits],
  () => {
    controller.invalidateDraft()
    emit('edited', state.limits ?? '')
  },
  { flush: 'sync' }
)
defineExpose({
  invalidateDraft: controller.invalidateDraft,
  hasInput: () => Boolean(state.incoming.trim() || state.goal.trim() || state.limits.trim() || trade.value?.hasInput()),
})
</script>

<template>
  <section
    class="flex flex-col gap-4 rounded-xl border border-gray-200 bg-white p-4 text-sm text-gray-800 dark:border-white/10 dark:bg-gray-900 dark:text-gray-100"
    aria-label="沟通回复建议"
  >
    <header class="flex flex-col gap-1">
      <h2 class="text-base font-semibold">沟通回复建议</h2>
      <p class="text-xs leading-relaxed text-gray-500 dark:text-gray-400">
        只生成可复制的回复建议，不会自动发送；请确认后再自行发送到聊天窗口。
      </p>
    </header>

    <div class="flex flex-col gap-1.5">
      <span id="communication-mode-label" class="text-xs font-medium text-gray-600 dark:text-gray-300">
        沟通方向
      </span>
      <div class="flex flex-wrap gap-1.5" role="group" aria-labelledby="communication-mode-label">
        <button
          v-for="option in expertOptions"
          :key="option.value"
          type="button"
          class="cursor-pointer rounded-full border px-3 py-1 text-xs transition-colors"
          :class="
            state.mode === option.value
              ? 'border-primary-500 bg-primary-50 font-medium text-primary-700 dark:border-primary-400 dark:bg-primary-500/15 dark:text-primary-200'
              : 'border-gray-200 text-gray-600 hover:bg-gray-50 dark:border-white/10 dark:text-gray-300 dark:hover:bg-white/5'
          "
          :aria-pressed="state.mode === option.value"
          @click="selectMode(option.value)"
        >
          {{ option.label }}
        </button>
      </div>
    </div>

    <label class="flex flex-col gap-1.5">
      <span class="text-xs font-medium text-gray-600 dark:text-gray-300">对方的消息（必填）</span>
      <textarea
        v-model="state.incoming"
        rows="3"
        class="w-full resize-y rounded-lg border border-gray-200 bg-transparent px-3 py-2 text-sm outline-none focus:border-primary-400 dark:border-white/10"
        placeholder="粘贴对方发来的原话"
      ></textarea>
    </label>

    <label class="flex flex-col gap-1.5">
      <span class="text-xs font-medium text-gray-600 dark:text-gray-300">我的目标</span>
      <textarea
        v-model="state.goal"
        rows="2"
        class="w-full resize-y rounded-lg border border-gray-200 bg-transparent px-3 py-2 text-sm outline-none focus:border-primary-400 dark:border-white/10"
        placeholder="希望这次回复达到什么效果，例如：同意换货但不退款"
      ></textarea>
    </label>

    <label class="flex flex-col gap-1.5">
      <span class="text-xs font-medium text-gray-600 dark:text-gray-300">私密限制（仅用于约束建议）</span>
      <textarea
        v-model="state.limits"
        rows="2"
        class="w-full resize-y rounded-lg border border-gray-200 bg-transparent px-3 py-2 text-sm outline-none focus:border-primary-400 dark:border-white/10"
        placeholder="例如：最高预算 5400 元，不主动提补偿"
      ></textarea>
      <span class="text-xs text-gray-500 dark:text-gray-400">
        仅在本机检查相同的字词和数字，不会把这栏内容发给模型。换种说法可能识别不到，复制前请核对。
      </span>
    </label>
    <TradeCheck v-if="showsTrade(state.mode)" ref="trade" :draft="state.suggestion" />

    <div class="flex items-center gap-2">
      <button
        type="button"
        class="cursor-pointer rounded-lg bg-primary-500 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-600 disabled:cursor-not-allowed disabled:opacity-50"
        :disabled="state.loading"
        @click="controller.generate()"
      >
        {{ state.loading ? '生成中…' : '生成建议' }}
      </button>
      <div v-if="state.loading" class="flex items-center gap-3 text-xs">
        <span role="status" class="text-gray-500 dark:text-gray-400">正在生成，请稍候…</span>
        <button type="button" class="rounded border px-2 py-1" @click="emit('cancel')">停止生成</button>
      </div>
    </div>

    <p
      v-if="state.error"
      role="alert"
      class="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-600 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300"
    >
      {{ state.error }}
    </p>

    <div class="flex flex-col gap-1.5">
      <span class="text-xs font-medium text-gray-600 dark:text-gray-300">回复建议</span>
      <textarea
        :value="state.suggestion"
        readonly
        rows="5"
        aria-label="可复制的回复建议"
        class="w-full resize-y rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm outline-none dark:border-white/10 dark:bg-white/5"
      ></textarea>
      <div class="flex flex-wrap items-center gap-2">
        <div v-if="state.suggestion" class="flex flex-wrap items-center gap-2 text-xs" role="group" aria-label="换一种说法">
          <span class="text-gray-500">重新生成：</span>
          <button type="button" class="rounded border px-2 py-1" :disabled="state.loading" @click="controller.generate('concise')">更简短</button>
          <button type="button" class="rounded border px-2 py-1" :disabled="state.loading" @click="controller.generate('gentle')">更委婉</button>
          <button type="button" class="rounded border px-2 py-1" :disabled="state.loading" @click="controller.generate('clear')">更明确</button>
        </div>
        <button
          type="button"
          class="cursor-pointer rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-medium transition-colors hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-white/10 dark:hover:bg-white/5"
          :disabled="!state.suggestion"
          @click="controller.copySuggestion()"
        >
          复制建议
        </button>
        <span v-if="state.copyStatus" role="status" aria-live="polite" class="text-xs text-green-600 dark:text-green-400">
          {{ state.copyStatus }}
        </span>
      </div>
    </div>
  </section>
</template>
