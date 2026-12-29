<script setup lang="ts">
import { computed, ref } from 'vue'
import { reviewQuote } from '../../services/chat-helper/transaction'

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
function clear() {
  limit.value = ''
  quote.value = ''
}
</script>

<template>
  <details class="rounded-lg border border-gray-200 px-3 py-2 text-sm dark:border-gray-700">
    <summary class="cursor-pointer font-medium">核对报价 · 仅本机</summary>
    <p class="my-2 text-xs text-gray-500">只核对下方填写的金额，不读取草稿，也不把金额发给模型。</p>
    <label class="flex items-center gap-2">我的身份
      <select v-model="side" class="rounded border p-1 dark:bg-gray-900" @change="clear">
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
