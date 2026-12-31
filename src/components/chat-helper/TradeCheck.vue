<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { reviewMessages } from './review-messages'
import { reviewDraftPrice, reviewQuote } from '../../services/chat-helper/transaction'

const { t } = useI18n({ useScope: 'local', messages: reviewMessages })
const side = ref<'buy' | 'sell' | ''>('')
const limit = ref('')
const quote = ref('')
const result = computed(() => {
  if (!side.value || !quote.value.trim()) return ''
  const check = reviewQuote({
    side: side.value,
    quote: quote.value,
    maxPrice: side.value === 'buy' ? limit.value : undefined,
    floorPrice: side.value === 'sell' ? limit.value : undefined,
  })
  if (check.status === 'no_limit') return '未设价格底线，暂不判断。'
  if (check.status === 'manual_review') return '请填写一个明确金额，区间或约数需手动核对。'
  if (check.status === 'violates_limit') return side.value === 'buy' ? '超过最高买价。' : '低于最低卖价。'
  return '此金额在设定范围内，运费和其他条件需另行核对。'
})
const props = defineProps<{ draft: string }>()
const draftStatus = computed(() => reviewDraftPrice(props.draft, side.value, limit.value))
const messages = {
  inactive: '',
  manual_review: '草稿金额或条件不明确，请手动核对总价。',
  above_max: '草稿中的金额超过最高买价，建议修改后再使用。',
  below_floor: '草稿中的金额低于最低卖价，建议修改后再使用。',
  amount_in_range: '识别出的单笔金额在范围内。请另行核对数量、费用和条件。',
} as const

function hasInput() {
  return Boolean(limit.value.trim() || quote.value.trim())
}

function confirmDiscard() {
  return !hasInput() || window.confirm(t('discardAmounts'))
}

function changeSide(event: Event) {
  const select = event.target as HTMLSelectElement
  const next = select.value
  if (next === side.value) return
  if ((next !== '' && next !== 'buy' && next !== 'sell') || !confirmDiscard()) {
    select.value = side.value
    return
  }
  clear()
  side.value = next
}

defineExpose({ hasInput, confirmDiscard })

function clear() {
  limit.value = ''
  quote.value = ''
}
</script>

<template>
  <p v-if="draftStatus !== 'inactive'" role="status" class="rounded border px-3 py-2 text-sm"
    :class="draftStatus === 'amount_in_range' ? 'border-gray-300' : 'border-amber-500 text-amber-800 dark:text-amber-300'">
    {{ messages[draftStatus] }}
  </p>
  <details class="rounded-lg border border-gray-200 px-3 py-2 text-sm dark:border-gray-700">
    <summary class="cursor-pointer font-medium">核对报价 · 仅本机</summary>
    <p class="my-2 text-xs text-gray-500">选定身份和底线后，本机还会核对草稿中的单笔人民币金额。这里只提示，不会阻止复制。</p>
    <label class="flex items-center gap-2">我的身份
      <select :value="side" class="rounded border p-1 dark:bg-gray-900" @change="changeSide">
        <option value="">请选择</option>
        <option value="buy">买家</option>
        <option value="sell">卖家</option>
      </select>
    </label>
    <div v-if="side" class="mt-2 grid gap-2 sm:grid-cols-2">
      <label>{{ side === 'buy' ? '最高买价（元）' : '最低卖价（元）' }}
        <input v-model="limit" type="text" inputmode="decimal" autocomplete="off" class="w-full rounded border bg-transparent p-2" />
      </label>
      <label>待核对报价（元）
        <input v-model="quote" type="text" inputmode="decimal" autocomplete="off" class="w-full rounded border bg-transparent p-2" />
      </label>
    </div>
    <p role="status" class="mt-2">{{ result }}</p>
    <button v-if="limit || quote" type="button" class="mt-1 text-xs underline" @click="clear">清除金额</button>
  </details>
</template>
