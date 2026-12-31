<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { reviewMessages } from './review-messages'
import { useDataService, useMessageService } from '@/services'
import { loadSessionHistoryPreview } from '../../services/chat-helper/history-source'
import { confirmSelection, refreshSelection, type ReadyPreview } from '../../services/chat-helper/selection-context'
import {
  hasIndependentSources,
  hasPrivateAnalysisContent,
  observeSelected,
  sharingSummary,
  type ApprovedContext,
} from '../../services/chat-helper/context-draft'
import { isProfileSource, makeLocalPreview } from '../../services/chat-helper/preview'
import { buildStyleHints } from '../../services/chat-helper/style-hints'
import {
  MAX_PASTED_CHARS,
  MAX_PASTED_LINES,
  appendPastedTranscript,
  parsePastedConversation,
  PastedConversationError,
} from '../../services/chat-helper/pasted-conversation'
import { isQuotableContent, selectHistory } from '../../services/chat-helper/history'
import HistoryScopePicker from './HistoryScopePicker.vue'
import { bindObservations, profileScope } from '../../services/chat-helper/profile-session'
import {
  createReviewVault,
  loadStoredReviews,
  revokeStoredReview,
  type StoredReviewDecision,
} from '../../services/chat-helper/review-vault'
import type { Observation } from '../../services/chat-helper/profile'
import HistoryPreview from './HistoryPreview.vue'
import LocalScreenshot from './LocalScreenshot.vue'

const { t: reviewText } = useI18n({ useScope: 'local', messages: reviewMessages })
const props = defineProps<{ sessionId: string; limits: string; hasReplyInput?: () => boolean }>()
const emit = defineEmits<{ invalidate: []; identity: [] }>()
const services = { data: useDataService(), messages: useMessageService() }
const members = shallowRef<{ id: string; label: string }[]>([])
const loadingMembers = ref(false)
let memberRevision = 0
const source = ref<'none' | 'session' | 'paste'>('none')
const pasted = ref('')
const historyKeyword = ref('')
const meId = ref('')
const otherId = ref('')
const pending = ref(false)
const error = ref('')
const snapshot = shallowRef<ReadyPreview>()
const ids = ref<number[]>([])
const useStyle = ref(false)
interface ReviewRow {
  observation: Observation
  decision: StoredReviewDecision | null
  legacyDecision?: StoredReviewDecision | null
  editing: boolean
  draft: string
}
const observations = ref<ReviewRow[]>([])
const saving = ref(false)
// Plain text only: never keep a withdrawn citation, observation or contact identifier.
const detachedDrafts = shallowRef<string[]>([])
const reviewing = computed(() => saving.value || observations.value.some((row) => row.editing))
const transcriptLocked = computed(() => reviewing.value || detachedDrafts.value.length > 0)
const storageNotice = ref('')
const pendingReviews = shallowRef<readonly Observation[]>()

function localVault() {
  if (source.value !== 'session') return null
  try {
    return createReviewVault(window.localStorage)
  } catch {
    return null
  }
}

async function revokeLegacyReview(row: ReviewRow) {
  const target = snapshot.value
  if (source.value !== 'session' || !target || saving.value || !row.legacyDecision) return
  if (!observations.value.includes(row)) return
  const ticket = revision
  saving.value = true
  error.value = ''
  try {
    const vault = localVault()
    if (!vault) throw new Error('Review storage unavailable')
    await revokeStoredReview(vault, reviewTarget(target), row.observation, 'legacy')
    if (ticket === revision) row.legacyDecision = null
  } catch {
    if (ticket === revision) error.value = reviewText('oldFailure')
  } finally {
    if (ticket === revision) saving.value = false
  }
}

function setEditing(row: ReviewRow, editing: boolean) {
  row.draft = editing && row.decision?.action === 'correct' ? row.decision.correction : ''
  row.editing = editing
}

async function review(row: ReviewRow, decision: StoredReviewDecision | null) {
  const target = snapshot.value
  if (!target || saving.value || !observations.value.includes(row)) return
  if (decision?.action === 'correct' && !isQuotableContent(decision.correction)) return
  const ticket = revision
  const submittedDraft = row.draft
  saving.value = true
  error.value = ''
  try {
    const vault = localVault()
    if (source.value === 'session' && !vault) {
      error.value = reviewText('unavailable')
      return
    }
    if (decision) {
      const context = await approved()
      if (!context || ticket !== revision || target !== snapshot.value) return
      const checked = bindObservations(target, rows.value, ids.value, [row.observation])
      if (!checked.length) throw new Error('Invalid evidence')
      await vault?.save(
        reviewTarget(target),
        { ...profileScope(target), observation: row.observation, ...decision },
        () => ticket === revision && target === snapshot.value
      )
    } else {
      if (vault) {
        const result = await revokeStoredReview(
          vault,
          reviewTarget(target),
          row.observation,
          'current',
          () => ticket === revision
        )
        if (ticket !== revision) return
        row.legacyDecision = result.legacyDecision
        if (result.lookupFailed) error.value = reviewText('lookupFailure')
      }
    }
    if (ticket !== revision) return
    row.decision = decision
    // Saving can finish after the user has started a second correction.
    if (row.draft === submittedDraft) {
      row.editing = false
      row.draft = ''
    }
  } catch {
    if (ticket === revision) error.value = reviewText('changeFailure')
  } finally {
    if (ticket === revision) saving.value = false
  }
}
let revision = 0
let analysis: AbortController | undefined
const rows = computed(() => snapshot.value?.selection.messages ?? [])
const selected = computed(() => {
  const wanted = new Set(ids.value)
  return rows.value.filter((row) => wanted.has(row.messageId))
})
const sharing = computed(() => sharingSummary(selected.value))
const otherCount = computed(() => sharing.value.analysis.count)
const hasEvidence = computed(() => hasIndependentSources(selected.value))
const privateConflict = computed(
  () => !sharing.value.analysis.tooLarge && hasPrivateAnalysisContent(selected.value, props.limits)
)
const analysisDisabled = computed(
  () =>
    reviewing.value || pending.value || sharing.value.analysis.tooLarge || !hasEvidence.value || privateConflict.value
)

// Look up the entire approved remark, not just the span selected by the model.
const sourceMessages = computed(() => {
  const approved = new Map<number, string>()
  for (const row of selected.value) {
    if (isProfileSource(row)) approved.set(row.messageId, row.content)
  }
  return approved
})

function visibleCitation(id: number, quote: string) {
  const source = sourceMessages.value.get(id)
  if (!source || !quote.trim()) return null
  const start = source.indexOf(quote)
  if (start < 0) return null
  // A repeated fragment cannot identify which occurrence was intended.
  if (source.indexOf(quote, start + 1) >= 0) return { before: source, match: '', after: '' }
  return { before: source.slice(0, start), match: quote, after: source.slice(start + quote.length) }
}

function originalRemarks(observation: Observation) {
  return observation.citations.map(({ messageId, quote }) => ({
    messageId,
    span: visibleCitation(messageId, quote),
  }))
}
const hints = computed(() =>
  snapshot.value ? buildStyleHints(makeLocalPreview(confirmSelection(snapshot.value, [], false).input).style) : []
)

function withdrawMessage(messageId: number) {
  if (pending.value || !ids.value.includes(messageId)) return
  ids.value = ids.value.filter((id) => id !== messageId)
}

function invalidate() {
  revision++
  analysis?.abort()
  analysis = undefined
  pending.value = false
  pendingReviews.value = undefined
  observations.value = []
  saving.value = false
  storageNotice.value = ''
  error.value = ''
  emit('invalidate')
}
function revokeSharing() {
  useStyle.value = false
  if (ids.value.length) ids.value = []
}

function clearPreview() {
  invalidate()
  snapshot.value = undefined
  ids.value = []
  useStyle.value = false
  detachedDrafts.value = []
}
function changePair() {
  clearPreview()
  emit('identity')
}
watch(
  [meId, otherId],
  ([me, other], [previousMe, previousOther]) => {
    // Keep a query entered before the initial choice, never one from another participant.
    if ((previousMe && previousMe !== me) || (previousOther && previousOther !== other)) {
      historyKeyword.value = ''
    }
    changePair()
  },
  { flush: 'sync' }
)
watch(pasted, clearPreview, { flush: 'sync' })
watch(historyKeyword, clearPreview, { flush: 'sync' })
const unsavedDrafts = computed(() =>
  observations.value
    .filter(
      (row) =>
        row.editing &&
        isQuotableContent(row.draft) &&
        (row.decision?.action !== 'correct' || row.draft !== row.decision.correction)
    )
    .map((row) => row.draft)
)
watch(
  [ids, useStyle, () => props.limits],
  () => {
    const drafts = unsavedDrafts.value
    if (drafts.length) detachedDrafts.value = [...new Set([...detachedDrafts.value, ...drafts])]
    invalidate()
  },
  { flush: 'sync' }
)
onBeforeUnmount(() => {
  memberRevision++
  revision++
  pendingReviews.value = undefined
  analysis?.abort()
})

const screenshot = ref<InstanceType<typeof LocalScreenshot>>()
function appendTranscript(text: string): string {
  if (source.value !== 'paste' || transcriptLocked.value) return '请先完成当前对话的校对。'
  try {
    pasted.value = appendPastedTranscript(pasted.value, text)
    return ''
  } catch (cause) {
    return previewError(cause)
  }
}

function confirmDiscard(action: 'source' | 'close' | 'clear' | 'member' = 'source') {
  if (props.hasReplyInput?.()) return window.confirm(reviewText('discardReply'))
  if (action === 'clear' || action === 'member') return true
  const hasDraft =
    pasted.value.trim() || screenshot.value?.hasInput || detachedDrafts.value.length || unsavedDrafts.value.length
  return !hasDraft || window.confirm(reviewText(action === 'close' ? 'discardOnClose' : 'discardSource'))
}

async function switchSource(next: 'none' | 'session' | 'paste') {
  if (next === source.value && (next !== 'session' || loadingMembers.value || members.value.length)) return
  if (next !== source.value && !confirmDiscard(next === 'none' ? 'clear' : 'source')) return
  const ticket = ++memberRevision
  loadingMembers.value = false
  if (next !== source.value) {
    screenshot.value?.clear()
    source.value = next
    meId.value = otherId.value = pasted.value = ''
    historyKeyword.value = ''
    members.value = []
    changePair()
  }
  if (next !== 'session') return
  error.value = ''
  loadingMembers.value = true
  try {
    const all = await services.data.getMembers(props.sessionId)
    if (ticket !== memberRevision) return
    members.value = all.flatMap((member) => {
      const id = String(member.platformId ?? '').trim()
      const label = member.groupNickname?.trim() || member.accountName?.trim() || id
      return id ? [{ id, label }] : []
    })
    if (!members.value.length) error.value = '未找到可选择的成员，请检查会话或重新读取。'
  } catch {
    if (ticket === memberRevision) error.value = '无法读取本机会话成员。'
  } finally {
    if (ticket === memberRevision) loadingMembers.value = false
  }
}
async function readPair(): Promise<ReadyPreview> {
  if (source.value === 'paste') {
    const input = parsePastedConversation(pasted.value, 'pasted:' + props.sessionId)
    return {
      status: 'ready',
      sessionId: input.sessionId,
      meId: 'self',
      otherId: 'peer',
      selection: selectHistory({ ...input, recentLimit: 100 }),
    }
  }
  if (source.value !== 'session' || !meId.value || !otherId.value) throw new Error()
  const ticket = revision
  const keyword = historyKeyword.value.trim()
  const result = await loadSessionHistoryPreview(
    {
      sessionId: props.sessionId,
      meId: meId.value,
      otherId: otherId.value,
      keywords: keyword ? [keyword] : [],
      relatedLimit: keyword ? 10 : 0,
    },
    services,
    () => ticket === revision
  )
  if (result.status !== 'ready' || result.meId !== meId.value || result.otherId !== otherId.value) throw new Error()
  return result
}
function previewError(cause: unknown): string {
  if (cause instanceof PastedConversationError) {
    if (cause.kind === 'too_long') return `对话超过 ${MAX_PASTED_CHARS} 个字符，请分批粘贴。`
    if (cause.kind === 'too_many_lines') return `对话超过 ${MAX_PASTED_LINES} 行，请分批粘贴。`
    if (cause.kind === 'invalid_lines') {
      const lines = cause.lineNumbers
      const first = lines.slice(0, 5).join('、')
      const location =
        lines.length > 5 ? `共 ${lines.length} 行格式有误，请先检查第 ${first} 行` : `请检查第 ${first} 行`
      return `${location}。每条消息请以“我：”或“对方：”开头，冒号后填写正文。`
    }
  }
  return '预览失败，请核对双方身份后重试。'
}

async function previewLocal() {
  if (transcriptLocked.value) return
  clearPreview()
  const ticket = revision
  pending.value = true
  try {
    const result = await readPair()
    if (ticket !== revision) return
    snapshot.value = result
    if (!result.selection.messages.length && !result.limited) {
      error.value = '未找到双方可引用的消息。'
    }
  } catch (cause) {
    if (ticket === revision) error.value = previewError(cause)
  } finally {
    if (ticket === revision) pending.value = false
  }
}
async function approved(): Promise<ApprovedContext | undefined> {
  if (!snapshot.value || (!ids.value.length && !useStyle.value)) return undefined
  const ticket = revision
  const value = confirmSelection(snapshot.value, ids.value, useStyle.value)
  const latest = await readPair()
  if (ticket !== revision) throw new Error('选择已发生变化，请重新生成。')
  return refreshSelection(value, latest)
}
defineExpose({ approved, confirmClose: () => confirmDiscard('close') })
function stopAnalysis() {
  if (!analysis) return
  revision++
  analysis.abort()
  analysis = undefined
  pending.value = false
}

function reviewTarget(target: ReadyPreview) {
  const { sessionId, meId, otherId } = target
  return { sessionId, meId, otherId, originals: sourceMessages.value }
}

async function loadReview(
  vault: ReturnType<typeof localVault>,
  target: ReadyPreview,
  observation: Observation,
  ticket: number
) {
  if (!vault) return { decision: null }
  return loadStoredReviews(
    vault,
    reviewTarget(target),
    observation,
    () => ticket === revision && target === snapshot.value
  )
}

async function displayReviews(target: ReadyPreview, bound: readonly Observation[], ticket: number) {
  if (!bound.length) {
    error.value = '没有可由两条不同原文支持的观察。'
    return
  }
  const vault = localVault()
  try {
    if (source.value === 'session' && !vault) throw new Error('Review storage unavailable')
    const reviewed = await Promise.all(
      bound.map(async (observation) => ({
        observation,
        ...(await loadReview(vault, target, observation, ticket)),
        editing: false,
        draft: '',
      }))
    )
    if (ticket !== revision) return
    pendingReviews.value = undefined
    storageNotice.value = ''
    observations.value = reviewed
  } catch {
    if (ticket !== revision) return
    pendingReviews.value = bound
    storageNotice.value = '无法读取本机纠错，已隐藏本次推测。恢复后可在本机重试，不会再次发送原话。'
  }
}

function discardReviews() {
  if (!pendingReviews.value) return
  // A local read can finish after the user discards this batch.
  revision++
  pending.value = false
  pendingReviews.value = undefined
  storageNotice.value = ''
}

async function retryReviews() {
  const bound = pendingReviews.value
  const target = snapshot.value
  if (!bound || !target || pending.value || reviewing.value || source.value !== 'session') return
  const ticket = revision
  pending.value = true
  error.value = ''
  try {
    const context = await approved()
    if (ticket !== revision) return
    if (!context || target !== snapshot.value) throw new Error('Selection unavailable')
    await displayReviews(target, bound, ticket)
  } catch {
    if (ticket !== revision) return
    invalidate()
    error.value = '无法核对所选原话，请重新预览后再分析。'
  } finally {
    if (ticket === revision) pending.value = false
  }
}

async function analyze() {
  if (pendingReviews.value || analysisDisabled.value) return
  invalidate()
  const ticket = revision
  const controller = new AbortController()
  analysis = controller
  pending.value = true
  try {
    const context = await approved()
    if (!context || ticket !== revision) return
    if (source.value === 'session' && !localVault()) {
      storageNotice.value = '本机纠错存储不可用，未发送原话。请恢复存储后再分析。'
      return
    }
    const { completeDraft } = await import('../../services/chat-helper/draft-client')
    if (ticket !== revision || controller.signal.aborted) return
    const result = await observeSelected(context, completeDraft, controller.signal, props.limits)
    if (ticket !== revision) return
    refreshSelection(context, await readPair())
    if (ticket !== revision) return
    const target = snapshot.value
    if (!target) return
    const bound = bindObservations(target, rows.value, ids.value, result)
    await displayReviews(target, bound, ticket)
  } catch {
    if (ticket === revision) error.value = '本次分析未完成，请检查模型和所选消息后重试。'
  } finally {
    if (ticket === revision) {
      analysis = undefined
      pending.value = false
    }
  }
}
</script>

<template>
  <div class="space-y-2 px-3 py-2 text-sm">
    <div class="flex flex-wrap gap-3 text-primary-600">
      <button type="button" :disabled="loadingMembers" @click="switchSource('session')">
        {{
          loadingMembers ? '正在读取成员…' : source === 'session' && !members.length ? '重新读取成员' : '选择会话记录'
        }}
      </button>
      <button type="button" @click="switchSource('paste')">粘贴双方对话 / 截图</button>
      <button v-if="source !== 'none'" type="button" @click="switchSource('none')">清除背景</button>
    </div>
    <template v-if="source === 'session'">
      <label class="block space-y-1">
        <span class="text-xs text-gray-600 dark:text-gray-300">查找较早的原话（可选）</span>
        <input
          v-model="historyKeyword"
          type="search"
          :disabled="transcriptLocked"
          autocomplete="off"
          maxlength="80"
          placeholder="输入一个关键词，再点预览"
          class="w-full rounded-md border bg-transparent px-2 py-1.5"
          @keydown.enter.prevent.stop="!pending && meId && otherId && meId !== otherId && previewLocal()"
        />
      </label>
      <p v-if="historyKeyword.trim()" class="text-xs text-gray-500 dark:text-gray-400">
        预览会同时列出最近发言和最多 10 条相关原文。关键词仅用于检索，不单独发给模型。
      </p>
      <HistoryScopePicker
        :confirm-change="() => confirmDiscard('member')"
        v-model:me-id="meId"
        v-model:other-id="otherId"
        :members="members"
        :busy="pending || loadingMembers || transcriptLocked"
        :show-progress="pending || loadingMembers"
        :selected-count="ids.length"
        @preview="previewLocal"
      />
    </template>
    <template v-if="source === 'paste'">
      <LocalScreenshot ref="screenshot" :transcript-locked="transcriptLocked" :append-transcript="appendTranscript" />
      <p v-if="transcriptLocked" role="status" class="text-xs text-gray-600 dark:text-gray-300">
        <template v-if="reviewing">请先保存或取消手写更正，再修改对话或添加截图文字。</template>
        <template v-else>如需保留更正，请先复制下方的临时文字。主动丢弃后即可修改对话或添加截图文字。</template>
      </p>
      <textarea
        v-model="pasted"
        :readonly="transcriptLocked"
        class="w-full rounded-lg border p-2 dark:bg-transparent"
        rows="4"
        aria-label="双方对话"
        placeholder="每行以 我： 或 对方： 开头，预览最近 100 条"
        @paste="screenshot?.paste($event)"
      />
      <button
        type="button"
        :disabled="transcriptLocked"
        class="text-primary-600 disabled:opacity-50"
        @click="previewLocal"
      >
        本机预览
      </button>
    </template>
    <template v-if="snapshot">
      <details v-if="detachedDrafts.length" class="rounded-md border px-3 py-2 text-sm">
        <summary class="cursor-pointer font-medium">未保存的手写更正（{{ detachedDrafts.length }}）</summary>
        <p class="my-2 text-xs text-gray-600 dark:text-gray-300">
          {{ reviewText('detachedHelp') }}
        </p>
        <textarea
          v-for="(text, index) in detachedDrafts"
          :key="index"
          :value="text"
          :aria-label="`未保存的更正 ${index + 1}`"
          readonly
          rows="2"
          class="mb-2 w-full rounded border p-2 dark:bg-transparent"
        />
        <button type="button" class="text-xs text-primary-600 dark:text-primary-400" @click="detachedDrafts = []">
          丢弃临时文字
        </button>
      </details>
      <p v-if="snapshot.limited" role="status" class="text-xs text-gray-600 dark:text-gray-300">
        {{ rows.length ? '本次预览只覆盖部分记录。' : '本次查找范围内没有双方可引用的文字。' }}
        还有更早的记录未检查，可换用更具体的关键词。
      </p>
      <HistoryPreview :rows="rows" :selected-ids="ids" :busy="pending" @change="ids = [...$event]" />
      <details v-if="selected.length" class="rounded-lg border border-gray-200 p-2 dark:border-gray-700">
        <summary class="cursor-pointer text-sm font-medium">
          核对将发给模型的历史原话（{{ selected.length }} 条）
        </summary>
        <p class="mt-2 text-xs text-gray-600 dark:text-gray-300">
          生成回复会附带以下全部原话，分析对方时只附带对方的发言。原文中的个人信息不会自动隐藏。
        </p>
        <ol class="mt-2 max-h-60 space-y-3 overflow-y-auto">
          <li v-for="entry in selected" :key="entry.messageId" class="min-w-0 text-xs">
            <div class="flex flex-wrap items-baseline justify-between gap-2">
              <span class="font-medium">
                {{
                  entry.role === 'me'
                    ? '我 · 仅回复'
                    : isProfileSource(entry)
                      ? '对方 · 回复和分析'
                      : '对方 · 含引用，仅回复'
                }}
                · #{{ entry.messageId }}
              </span>
              <button
                type="button"
                class="text-primary-600 hover:underline disabled:opacity-50 dark:text-primary-400"
                :disabled="pending"
                :aria-label="`取消勾选第 ${entry.messageId} 条原话`"
                @click="withdrawMessage(entry.messageId)"
              >
                取消勾选
              </button>
            </div>
            <p class="mt-1 whitespace-pre-wrap break-words">{{ entry.content }}</p>
          </li>
        </ol>
      </details>
      <p v-if="source === 'paste'" class="text-xs text-gray-500 dark:text-gray-400">
        粘贴和截图中的「我」可勾选为对话原文，不计入本人风格样本。
      </p>
      <label v-if="hints.length" class="block">
        <input v-model="useStyle" type="checkbox" />
        参考我的表达习惯：{{ hints.join('，') }}
      </label>
      <p v-if="hints.length" class="text-xs text-gray-500 dark:text-gray-400">
        摘要按本次预览中符合条件的全部本人发言统计，与原文勾选无关。取消上方选项即可停用。
      </p>
      <section aria-label="发送范围" class="space-y-1 rounded-md border px-3 py-2 text-xs">
        <div class="flex flex-wrap items-baseline justify-between gap-2">
          <strong>发送给模型的内容</strong>
          <div v-if="useStyle || ids.length" class="flex flex-wrap gap-3">
            <button
              v-if="useStyle && ids.length"
              type="button"
              class="text-primary-600 dark:text-primary-400"
              @click="ids = []"
            >
              只取消原文勾选
            </button>
            <button
              type="button"
              class="font-medium text-primary-700 hover:underline dark:text-primary-300"
              @click="revokeSharing"
            >
              {{ useStyle ? (ids.length ? '停用原文和表达习惯' : '停用表达习惯') : '取消全部原文勾选' }}
            </button>
          </div>
        </div>
        <div aria-live="polite" class="space-y-1">
          <p>
            生成回复：附带 {{ sharing.reply.count }} 条原文，{{ sharing.reply.characters }} 字{{
              useStyle ? '，另附表达习惯摘要' : ''
            }}。
          </p>
          <p>
            分析对方：仅发送对方的 {{ sharing.analysis.count }} 条发言，{{ sharing.analysis.characters }}
            字。含引用的整条消息不参与分析。
          </p>
          <p v-if="otherCount >= 2 && !hasEvidence" role="status" class="text-xs text-gray-600 dark:text-gray-300">
            勾选的对方发言内容相同。请再选一条不同的原话，才能分析。
          </p>
          <p v-if="privateConflict" role="status" class="text-amber-700 dark:text-amber-300">
            所选对方发言与私密限制有重合，已暂停分析。请取消勾选相关发言。
          </p>
          <p v-if="sharing.reply.tooLarge" class="text-amber-700 dark:text-amber-300">
            {{ sharing.analysis.tooLarge ? '回复和分析都已超限' : '回复背景已超限' }}，请缩减到
            {{ sharing.messageLimit }} 条、{{ sharing.characterLimit }} 字以内。
          </p>
        </div>
        <p class="text-gray-500 dark:text-gray-400">原文中的姓名、账号等个人信息不会自动删除。</p>
      </section>
      <button
        v-if="!pendingReviews"
        type="button"
        :disabled="analysisDisabled"
        class="text-primary-600 disabled:opacity-50"
        @click="analyze"
      >
        分析对方的 {{ otherCount }} 条发言（至少两条）
      </button>
      <button
        v-if="pending && snapshot && !pendingReviews"
        type="button"
        class="ml-3 rounded border px-2 py-1 text-xs"
        @click="stopAnalysis"
      >
        停止分析
      </button>
      <p v-if="storageNotice" role="status">{{ storageNotice }}</p>
      <button
        v-if="pendingReviews"
        type="button"
        :disabled="pending"
        class="text-primary-600 disabled:opacity-50"
        @click="retryReviews"
      >
        {{ pending ? '正在核对原话…' : '仅重试读取本机纠错' }}
      </button>
      <button v-if="pendingReviews" type="button" class="ml-3 rounded border px-2 py-1 text-xs" @click="discardReviews">
        放弃本次分析结果
      </button>
      <p v-if="reviewing" role="status" class="text-xs text-gray-600 dark:text-gray-300">
        {{ saving ? '正在处理本机决定…' : '请先保存或取消手写更正，再修改关键词、重新预览或分析。' }}
      </p>
      <p v-if="observations.length" class="text-xs text-gray-500">
        {{
          source === 'session'
            ? '否定和手写更正仅保存在本机，按相同原文匹配，不发给模型。'
            : '粘贴记录没有固定联系人，纠错只在本次分析中有效。'
        }}
      </p>
      <article
        v-for="(row, index) in observations"
        :key="index"
        class="space-y-2 rounded-lg bg-gray-50 p-3 dark:bg-white/5"
      >
        <p v-if="row.decision?.action === 'reject'" class="text-gray-500">{{ reviewText('dismissed') }}</p>
        <p v-else-if="row.decision?.action === 'correct'" class="whitespace-pre-wrap break-words">
          <strong>{{ reviewText('mine') }}</strong>
          {{ row.decision.correction }}
        </p>
        <p v-else class="break-words">
          <strong>沟通倾向推测：</strong>
          {{ row.observation.summary }}
        </p>
        <details v-if="row.legacyDecision" class="text-xs text-gray-600 dark:text-gray-300">
          <summary class="cursor-pointer">{{ reviewText('older') }}</summary>
          <p>{{ reviewText('context') }}</p>
          <p v-if="row.legacyDecision.action === 'correct'" class="whitespace-pre-wrap break-words">
            {{ reviewText('correction') }}{{ row.legacyDecision.correction }}
          </p>
          <p v-else>{{ reviewText('rejected') }}</p>
          <button
            type="button"
            :disabled="saving"
            class="mt-2 text-primary-600 dark:text-primary-400"
            @click="revokeLegacyReview(row)"
          >
            {{ reviewText('undoOlder') }}
          </button>
        </details>
        <details>
          <summary class="cursor-pointer text-xs">核对原话（{{ row.observation.citations.length }} 条）</summary>
          <div
            v-for="cite in originalRemarks(row.observation)"
            :key="cite.messageId"
            class="mt-2 border-l-2 pl-2 text-xs"
          >
            <p class="mb-1 text-gray-500 dark:text-gray-400">
              对方 · {{ source === 'paste' ? '原文行号' : '消息编号' }} {{ cite.messageId }}
            </p>
            <blockquote v-if="cite.span" class="whitespace-pre-wrap break-words">
              <span>{{ cite.span.before }}</span>
              <mark v-if="cite.span.match" class="rounded-sm bg-amber-100 text-gray-900 dark:bg-amber-300">
                {{ cite.span.match }}
              </mark>
              <span>{{ cite.span.after }}</span>
            </blockquote>
            <p v-else role="status">所选原文已变化，请重新预览并分析。</p>
          </div>
        </details>
        <div v-if="row.editing" class="space-y-2">
          <textarea
            v-model="row.draft"
            :aria-label="reviewText('writeCorrection')"
            maxlength="500"
            rows="2"
            class="w-full rounded border p-2 dark:bg-transparent"
          />
          <div class="flex gap-4 text-xs">
            <button
              type="button"
              :disabled="saving || !isQuotableContent(row.draft)"
              @click="review(row, { action: 'correct', correction: row.draft.trim() })"
            >
              {{ source === 'session' ? reviewText('saveLocally') : reviewText('applyOnce') }}
            </button>
            <button type="button" :disabled="saving" @click="setEditing(row, false)">
              {{ $t('common.cancel') }}
            </button>
          </div>
        </div>
        <div v-else class="flex gap-4 text-xs text-primary-600">
          <button v-if="!row.decision" type="button" :disabled="saving" @click="review(row, { action: 'reject' })">
            {{ reviewText('rejectInference') }}
          </button>
          <button type="button" :disabled="saving" @click="setEditing(row, true)">
            {{ reviewText('writeCorrection') }}
          </button>
          <button v-if="row.decision" type="button" :disabled="saving" @click="review(row, null)">
            {{ reviewText('undo') }}
          </button>
        </div>
      </article>
    </template>
    <p v-if="error" role="alert">{{ error }}</p>
  </div>
</template>
