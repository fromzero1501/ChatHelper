<script lang="ts">
export interface ScopeMember {
  id: string
  label: string
}

export interface ScopeOption {
  id: string
  displayName: string
}

export type ScopeIssue = 'same' | 'unknown' | 'missing' | ''

export function getScopeOptions(members: readonly ScopeMember[]): ScopeOption[] {
  const counts = new Map<string, number>()
  for (const member of members) {
    const label = member.label.trim()
    if (!label) continue
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  return members.map((member) => {
    const label = member.label.trim()
    let displayName = label || `ID：${member.id}`
    if (label && (counts.get(label) ?? 0) > 1) displayName = `${label}（ID：${member.id}）`
    return { id: member.id, displayName }
  })
}

export function getScopeIssue(members: readonly ScopeMember[], meId: string, otherId: string): ScopeIssue {
  if (!meId || !otherId) return 'missing'
  if (meId === otherId) return 'same'
  if (!members.some((member) => member.id === meId)) return 'unknown'
  if (!members.some((member) => member.id === otherId)) return 'unknown'
  return ''
}

export interface ScopeSelectionState {
  members: readonly ScopeMember[]
  meId: string
  otherId: string
  busy: boolean
}

export function canPreviewScope(scope: ScopeSelectionState): boolean {
  return !scope.busy && getScopeIssue(scope.members, scope.meId, scope.otherId) === ''
}

export function resolveMemberSelection(id: string, oppositeId: string, busy: boolean): string | null {
  if (busy || !id || id === oppositeId) return null
  return id
}
</script>

<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{
  confirmChange?: () => boolean
  members: readonly ScopeMember[]
  meId: string
  otherId: string
  busy: boolean
  showProgress?: boolean
  selectedCount: number
}>()

const emit = defineEmits<{
  'update:meId': [id: string]
  'update:otherId': [id: string]
  preview: []
}>()

const options = computed(() => getScopeOptions(props.members))
const issue = computed(() => getScopeIssue(props.members, props.meId, props.otherId))
const alertMessage = computed(() => {
  if (issue.value === 'same') return '不能选择同一个人，请分别选择我和对方'
  if (issue.value === 'unknown') return '所选成员不在当前会话中，请重新选择'
  return ''
})
const hint = computed(() => {
  if (issue.value === 'missing') return '请先分别选择我和对方'
  if (issue.value === '') return '仅在本机预览，不会自动上传聊天记录。'
  return ''
})
const previewDisabled = computed(() => !canPreviewScope(props))

function selectMember(event: Event, currentId: string, oppositeId: string) {
  const select = event.target as HTMLSelectElement
  const id = resolveMemberSelection(select.value, oppositeId, props.busy)
  if (id === null || id === currentId || props.confirmChange?.() === false) {
    select.value = currentId
    return null
  }
  return id
}

function selectMe(event: Event) {
  const id = selectMember(event, props.meId, props.otherId)
  if (id !== null) emit('update:meId', id)
}

function selectOther(event: Event) {
  const id = selectMember(event, props.otherId, props.meId)
  if (id !== null) emit('update:otherId', id)
}

function requestPreview() {
  if (previewDisabled.value) return
  emit('preview')
}
</script>

<template>
  <section
    class="flex flex-col gap-3 rounded-xl border border-gray-200 bg-white p-4 text-sm text-gray-800 dark:border-white/10 dark:bg-gray-900 dark:text-gray-100"
    aria-label="选择会话双方"
  >
    <header class="flex flex-col gap-1">
      <h2 class="text-base font-semibold">选择会话双方</h2>
      <p class="text-xs leading-relaxed text-gray-500 dark:text-gray-400">
        请手动选择我和对方；同名的成员会显示 ID 以便区分，不能选择同一个人。
      </p>
    </header>

    <div class="grid gap-3 sm:grid-cols-2">
      <label class="flex flex-col gap-1.5">
        <span class="text-xs font-medium text-gray-600 dark:text-gray-300">我</span>
        <select
          :value="props.meId"
          :disabled="props.busy"
          class="w-full rounded-lg border border-gray-200 bg-transparent px-3 py-2 text-sm outline-none focus:border-primary-400 disabled:cursor-not-allowed disabled:opacity-50 dark:border-white/10"
          @change="selectMe"
        >
          <option value="" disabled>请选择我</option>
          <option
            v-for="option in options"
            :key="option.id"
            :value="option.id"
            :disabled="option.id === props.otherId"
          >
            {{ option.displayName }}
          </option>
        </select>
      </label>

      <label class="flex flex-col gap-1.5">
        <span class="text-xs font-medium text-gray-600 dark:text-gray-300">对方</span>
        <select
          :value="props.otherId"
          :disabled="props.busy"
          class="w-full rounded-lg border border-gray-200 bg-transparent px-3 py-2 text-sm outline-none focus:border-primary-400 disabled:cursor-not-allowed disabled:opacity-50 dark:border-white/10"
          @change="selectOther"
        >
          <option value="" disabled>请选择对方</option>
          <option
            v-for="option in options"
            :key="option.id"
            :value="option.id"
            :disabled="option.id === props.meId"
          >
            {{ option.displayName }}
          </option>
        </select>
      </label>
    </div>

    <p
      v-if="alertMessage"
      role="alert"
      class="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-600 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300"
    >
      {{ alertMessage }}
    </p>
    <p v-else-if="hint" class="text-xs leading-relaxed text-gray-500 dark:text-gray-400">{{ hint }}</p>

    <div class="flex flex-wrap items-center gap-2">
      <button
        type="button"
        class="cursor-pointer rounded-lg bg-primary-500 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-600 disabled:cursor-not-allowed disabled:opacity-50"
        :disabled="previewDisabled"
        @click="requestPreview"
      >
        本机预览
      </button>
      <span role="status" aria-live="polite" class="text-xs text-gray-600 dark:text-gray-300">
        已选聊天记录：{{ props.selectedCount }} 条
      </span>
      <span v-if="props.busy && props.showProgress !== false" class="text-xs text-gray-500 dark:text-gray-400">正在处理，请稍候…</span>
    </div>
  </section>
</template>
