<script lang="ts">
export interface PreviewRow {
  messageId: number
  role: 'me' | 'other'
  content: string
  hasReply?: boolean
}

export const roleLabels: Record<PreviewRow['role'], string> = {
  me: '我',
  other: '对方',
}

export function getSelectedRowIds(rows: readonly PreviewRow[], selectedIds: readonly number[]): number[] {
  const selected = new Set(selectedIds)
  const seen = new Set<number>()
  const ids: number[] = []
  for (const row of rows) {
    if (!selected.has(row.messageId) || seen.has(row.messageId)) continue
    seen.add(row.messageId)
    ids.push(row.messageId)
  }
  return ids
}

export function toggleRowSelection(
  rows: readonly PreviewRow[],
  selectedIds: readonly number[],
  messageId: number,
  checked: boolean
): number[] {
  const selected = new Set(getSelectedRowIds(rows, selectedIds))
  if (checked) selected.add(messageId)
  else selected.delete(messageId)
  const seen = new Set<number>()
  const next: number[] = []
  for (const row of rows) {
    if (!selected.has(row.messageId) || seen.has(row.messageId)) continue
    seen.add(row.messageId)
    next.push(row.messageId)
  }
  return next
}

export function resolveRowSelection(
  rows: readonly PreviewRow[],
  selectedIds: readonly number[],
  messageId: number,
  checked: boolean,
  busy: boolean
): number[] | null {
  if (busy) return null
  if (!rows.some((row) => row.messageId === messageId)) return null
  const current = getSelectedRowIds(rows, selectedIds)
  const next = toggleRowSelection(rows, selectedIds, messageId, checked)
  if (next.length === current.length && next.every((id, index) => id === current[index])) return null
  return next
}

export function resolveClearSelection(
  rows: readonly PreviewRow[],
  selectedIds: readonly number[],
  busy: boolean
): number[] | null {
  if (busy) return null
  return getSelectedRowIds(rows, selectedIds).length > 0 ? [] : null
}
</script>

<script setup lang="ts">
import { hasInlineQuote } from '../../services/chat-helper/preview'
import { computed } from 'vue'

const props = defineProps<{
  rows: readonly PreviewRow[]
  selectedIds: readonly number[]
  busy: boolean
}>()

const emit = defineEmits<{
  change: [ids: number[]]
}>()

const checkedIds = computed(() => new Set(getSelectedRowIds(props.rows, props.selectedIds)))
const selectedCount = computed(() => checkedIds.value.size)
const clearDisabled = computed(() => props.busy || selectedCount.value === 0)

function rowAriaLabel(row: PreviewRow, index: number): string {
  return `选择第 ${index + 1} 条消息（${roleLabels[row.role]}）`
}

function handleRowToggle(messageId: number, event: Event) {
  const checked = (event.target as HTMLInputElement).checked
  const next = resolveRowSelection(props.rows, props.selectedIds, messageId, checked, props.busy)
  if (next !== null) emit('change', next)
}

function clearSelection() {
  const next = resolveClearSelection(props.rows, props.selectedIds, props.busy)
  if (next !== null) emit('change', next)
}
</script>

<template>
  <section
    class="flex flex-col gap-3 rounded-xl border border-gray-200 bg-white p-4 text-sm text-gray-800 dark:border-white/10 dark:bg-gray-900 dark:text-gray-100"
    aria-label="聊天记录预览"
  >
    <header class="flex flex-col gap-1">
      <div class="flex flex-wrap items-start justify-between gap-2">
        <div class="flex flex-col gap-1">
          <h2 class="text-base font-semibold">聊天记录预览</h2>
          <p class="text-xs leading-relaxed text-gray-500 dark:text-gray-400">
            逐条勾选需要预览的消息；仅在本机预览，不会自动发送或上传。
          </p>
        </div>
        <button
          type="button"
          class="cursor-pointer rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-700 transition-colors hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-white/10 dark:text-gray-200 dark:hover:bg-white/5"
          :disabled="clearDisabled"
          @click="clearSelection"
        >
          取消选择
        </button>
      </div>
    </header>

    <p v-if="props.rows.length === 0" class="text-xs text-gray-500 dark:text-gray-400">暂无可预览的聊天记录</p>
    <ul v-else class="flex max-h-96 flex-col gap-2 overflow-y-auto pr-1" aria-label="聊天记录列表">
      <li
        v-for="(row, index) in props.rows"
        :key="row.messageId"
        class="rounded-lg border px-3 py-2"
        :class="
          row.role === 'me'
            ? 'border-primary-200 bg-primary-50 dark:border-primary-500/30 dark:bg-primary-500/10'
            : 'border-gray-200 bg-gray-50 dark:border-white/10 dark:bg-white/5'
        "
      >
        <label class="flex cursor-pointer items-start gap-2">
          <input
            type="checkbox"
            class="mt-1 h-4 w-4 shrink-0 accent-primary-500 disabled:cursor-not-allowed"
            :checked="checkedIds.has(row.messageId)"
            :disabled="props.busy"
            :aria-label="rowAriaLabel(row, index)"
            @change="handleRowToggle(row.messageId, $event)"
          />
          <span class="flex min-w-0 flex-1 flex-col gap-1">
            <span class="flex flex-wrap items-center gap-2 text-xs">
              <span
                class="rounded px-1.5 py-0.5 font-medium"
                :class="
                  row.role === 'me'
                    ? 'bg-primary-500/10 text-primary-600 dark:bg-primary-500/20 dark:text-primary-300'
                    : 'bg-gray-200/70 text-gray-600 dark:bg-white/10 dark:text-gray-300'
                "
              >
                {{ roleLabels[row.role] }}
              </span>
              <span class="text-gray-500 dark:text-gray-400">第 {{ index + 1 }} 条</span>
            </span>
            <span
              class="whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-sm leading-relaxed text-gray-800 dark:text-gray-100"
            >
              <span
                v-if="hasInlineQuote(row.content)"
                class="block text-xs font-medium text-amber-800 dark:text-amber-300"
              >
                这条消息可能含引用。勾选后，生成回复时会发送整条消息，不用于人物分析。
              </span>
              <span v-else-if="row.hasReply" class="block text-xs font-medium text-amber-800 dark:text-amber-300">
                这条消息是回复，不用于人物分析。
              </span>
              {{ row.content }}
            </span>
          </span>
        </label>
      </li>
    </ul>

    <footer class="flex flex-wrap items-center gap-2">
      <span role="status" aria-live="polite" class="text-xs text-gray-600 dark:text-gray-300">
        已选：{{ selectedCount }} 条（共 {{ props.rows.length }} 条）
      </span>
      <span v-if="props.busy" class="text-xs text-gray-500 dark:text-gray-400">正在处理，请稍候…</span>
    </footer>
  </section>
</template>
