<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import {
  createLocalScreenshot,
  localTextDetector,
  mergeScreenshotLines,
  pastedImage,
  recognizeScreenshot,
  MAX_SCREENSHOT_LINES,
  MAX_SCREENSHOT_CHARS,
  screenshotUsage,
  splitTranscript,
  isScreenshotLineText,
  transcribeLines,
  type ScreenshotLine,
} from '../../services/chat-helper/screenshot'

const props = defineProps<{
  transcriptLocked: boolean
  appendTranscript: (text: string) => string
}>()
const preview = ref('')
const message = ref('')
const loading = ref(false)
const zoom = ref(false)
const screenshotImage = ref<HTMLImageElement>()
const detector = localTextDetector()
const recognizing = ref(false)
const bulkText = ref('')
const hasInput = computed(() => bulkText.value.length > 0 || lines.value.some((line) => line.side || line.text.length))
const lines = ref<ScreenshotLine[]>([])
const replacement = ref<File>()
const makePreview = () =>
  createLocalScreenshot(URL, async (url) => {
    const image = new Image()
    image.src = url
    await image.decode()
    return { width: image.naturalWidth, height: image.naturalHeight }
  })
let local = makePreview()
let pendingImage: ReturnType<typeof makePreview> | undefined
let version = 0
const usage = computed(() => screenshotUsage(lines.value))
const ready = computed(
  () =>
    !props.transcriptLocked &&
    !bulkText.value.length &&
    !usage.value.exceedsLimit &&
    lines.value.length > 0 &&
    lines.value.every((row) => row.side && isScreenshotLineText(row.text))
)

function clear() {
  version++
  pendingImage?.clear()
  pendingImage = undefined
  replacement.value = undefined
  bulkText.value = ''
  local.clear()
  preview.value = message.value = ''
  lines.value = []
  recognizing.value = loading.value = zoom.value = false
}
onBeforeUnmount(clear)

async function recognize() {
  const image = screenshotImage.value
  if (loading.value || !detector || !image || !preview.value || recognizing.value || hasInput.value) return
  const ticket = version
  recognizing.value = true
  message.value = ''
  try {
    await image.decode()
    if (ticket !== version || image !== screenshotImage.value) return
    const detected = await recognizeScreenshot(detector, image)
    if (ticket !== version || image !== screenshotImage.value || hasInput.value) return
    if (!detected.length) {
      message.value = '未识别到文字，请裁剪图片或手动录入。'
      return
    }
    lines.value = detected
    message.value = '请核对文字和顺序，移除时间等非对话内容，再逐条选择发言人。'
  } catch {
    if (ticket === version) message.value = '本机识别未完成，请裁剪到 100 行以内或手动录入。'
  } finally {
    if (ticket === version) recognizing.value = false
  }
}

// Keep controls attached to the same editable row, including duplicate or empty text.
const lineKeys = new WeakMap<ScreenshotLine, symbol>()

function lineKey(line: ScreenshotLine): symbol {
  let key = lineKeys.get(line)
  if (!key) {
    key = Symbol()
    lineKeys.set(line, key)
  }
  return key
}

function moveLine(index: number, delta: -1 | 1) {
  const next = index + delta
  if (index < 0 || index >= lines.value.length || next < 0 || next >= lines.value.length) return
  const [line] = lines.value.splice(index, 1)
  lines.value.splice(next, 0, line)
}

function joinPrevious(index: number) {
  if (index < 1 || index >= lines.value.length) return
  try {
    const joined = mergeScreenshotLines(lines.value[index - 1], lines.value[index])
    lines.value.splice(index - 1, 2, joined)
    message.value = '已合并，请核对连接处的空格和标点。'
  } catch {
    message.value = '请检查两条原文是否为空，或发言人是否不同。'
  }
}

function pasteTranscript() {
  if (!bulkText.value.trim() || recognizing.value || !preview.value) return
  try {
    const incoming = splitTranscript([{ rawValue: bulkText.value }])
    if (!incoming.length) return
    const current = lines.value.filter((row) => row.side || row.text.length)
    const combined = [...current, ...incoming]
    if (screenshotUsage(combined).exceedsLimit) throw new Error('Too many lines')
    lines.value = combined
    bulkText.value = ''
    message.value = '已按行添加。请删除无关文字，核对顺序并逐条选择发言人。'
  } catch {
    message.value = '合计最多 100 行、12000 字。请分批添加，原有校对内容已保留。'
  }
}

function addLine() {
  if (lines.value.length >= MAX_SCREENSHOT_LINES) return
  lines.value.push({ side: '', text: '' })
}

async function show(file: File) {
  if (hasInput.value) {
    // A newer choice also cancels a previous replacement still being decoded.
    if (pendingImage) {
      version++
      pendingImage.clear()
      pendingImage = undefined
      loading.value = false
    }
    replacement.value = file
    return
  }
  await replaceImage(file)
}

async function confirmReplacement() {
  const file = replacement.value
  if (!file) return
  await replaceImage(file)
}

async function replaceImage(file: File) {
  const ticket = ++version
  pendingImage?.clear()
  const candidate = makePreview()
  pendingImage = candidate
  replacement.value = undefined
  recognizing.value = false
  loading.value = true
  message.value = ''
  const edits = JSON.stringify([lines.value, bulkText.value])
  try {
    const url = await candidate.replace(file)
    if (ticket !== version || !url) return
    // Text can change while a large image is decoding. Ask again before discarding it.
    if (edits !== JSON.stringify([lines.value, bulkText.value])) {
      replacement.value = file
      return
    }
    local.clear()
    local = candidate
    bulkText.value = ''
    zoom.value = false
    lines.value = []
    preview.value = url
    addLine()
  } catch (error) {
    if (ticket === version) {
      const reason = error instanceof Error ? error.message : '请选择其他图片。'
      message.value = preview.value ? `原截图和校对文字已保留。${reason}` : reason
    }
  } finally {
    if (candidate !== local) candidate.clear()
    if (ticket === version) {
      pendingImage = undefined
      loading.value = false
    }
  }
}
function choose(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) void show(file)
}
function paste(event: ClipboardEvent) {
  const file = pastedImage(event.clipboardData)
  if (!file) return
  event.preventDefault()
  event.stopPropagation()
  void show(file)
}
function append() {
  if (!ready.value) return
  try {
    const problem = props.appendTranscript(transcribeLines(lines.value))
    if (problem) {
      message.value = problem
      return
    }
    clear()
  } catch {
    message.value = '请核对每行的发言人和原文。'
  }
}
defineExpose({ paste, clear, hasInput })
</script>

<template>
  <section
    aria-label="本机截图校对"
    class="space-y-2 rounded-lg border border-gray-200 p-3 dark:border-gray-700"
    @paste="paste"
  >
    <div tabindex="0" class="rounded-md focus-visible:outline-2 focus-visible:outline-primary-500">
      <label class="cursor-pointer font-medium text-primary-600 dark:text-primary-400">
        选择截图
        <input type="file" accept="image/png,image/jpeg,image/webp" class="sr-only" @change="choose" />
      </label>
      <span class="ml-2 text-xs">或点此按 Ctrl+V 粘贴图片</span>
    </div>
    <p class="text-xs text-gray-500 dark:text-gray-400">
      图片仅在本机显示，不会发给模型。{{
        detector ? '可在录入前使用本机识别。' : '当前环境不支持本机识别，请对照截图手动录入。'
      }}
    </p>
    <p v-if="message" role="status">{{ message }}</p>
    <div v-if="replacement" role="alert" class="space-y-2 rounded-md border border-amber-400 p-2">
      <p>替换截图会清空本次尚未添加的校对文字。要保留文字，请先添加到下方。</p>
      <div class="flex flex-wrap gap-3">
        <button
          type="button"
          class="font-medium text-primary-600 dark:text-primary-400"
          @click="replacement = undefined"
        >
          保留当前截图
        </button>
        <button type="button" @click="confirmReplacement">放弃校对并替换</button>
      </div>
    </div>
    <div v-if="preview || loading" class="space-y-2">
      <div class="flex items-center gap-3">
        <span v-if="loading" role="status">正在读取图片…</span>
        <button v-else type="button" :aria-pressed="zoom" @click="zoom = !zoom">
          {{ zoom ? '适应宽度' : '原图大小' }}
        </button>
        <button type="button" class="ml-auto" @click="clear">移除截图和未添加的文字</button>
      </div>
      <div v-if="preview" class="max-h-64 overflow-auto rounded-md" tabindex="0" aria-label="截图预览">
        <img ref="screenshotImage" :src="preview" alt="当前对话截图" :class="zoom ? 'max-w-none' : 'max-w-full'" />
      </div>
      <template v-if="preview">
        <button
          v-if="detector && !hasInput"
          type="button"
          class="text-primary-600 disabled:opacity-50 dark:text-primary-400"
          :disabled="recognizing"
          @click="recognize"
        >
          {{ recognizing ? '正在本机识别…' : '在本机提取文字' }}
        </button>
        <div class="flex flex-wrap justify-between gap-1 text-xs text-gray-500 dark:text-gray-400">
          <span>已录入 {{ usage.count }} / {{ MAX_SCREENSHOT_LINES }} 行</span>
          <span>{{ usage.characters }} / {{ MAX_SCREENSHOT_CHARS }} 字</span>
        </div>
        <p v-if="usage.exceedsLimit" role="alert" class="text-xs text-amber-700 dark:text-amber-300">
          文字超出上限，请删减后分批添加。校对内容仍保留在这里。
        </p>
        <p v-else-if="usage.count === MAX_SCREENSHOT_LINES" role="status" class="text-xs">
          已达到行数上限，请先添加本批文字。
        </p>
        <details class="rounded-md border p-2" :open="bulkText.length > 0 || undefined">
          <summary class="cursor-pointer text-sm">粘贴已提取的多行文字</summary>
          <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
            可用系统截图工具先提取文字。这里每行一条，不会猜测发言人。
          </p>
          <textarea
            v-model="bulkText"
            aria-label="截图提取的文字"
            placeholder="在这里粘贴文字，保留已有校对行"
            rows="3"
            class="mt-2 w-full rounded border bg-transparent p-2"
          />
          <div class="flex gap-3 text-xs">
            <button
              type="button"
              class="text-primary-600 disabled:opacity-50"
              :disabled="recognizing || !bulkText.trim()"
              @click="pasteTranscript"
            >
              按行添加到校对区
            </button>
            <button v-if="bulkText.length" type="button" @click="bulkText = ''">清空未添加的文字</button>
          </div>
        </details>
        <div v-for="(line, index) in lines" :key="lineKey(line)" class="flex flex-wrap gap-2">
          <select v-model="line.side" :aria-label="`第 ${index + 1} 条发言人`" class="rounded border bg-transparent">
            <option value="" disabled>发言人</option>
            <option>我</option>
            <option>对方</option>
          </select>
          <input
            v-model="line.text"
            :aria-label="`第 ${index + 1} 条原文`"
            placeholder="按截图填写一条原话"
            class="min-w-0 flex-1 rounded border bg-transparent px-2"
          />
          <button type="button" :aria-label="`移除第 ${index + 1} 条`" @click="lines.splice(index, 1)">移除</button>
          <div v-if="lines.length > 1" class="flex w-full gap-3 text-xs text-primary-600 dark:text-primary-400">
            <button
              type="button"
              :disabled="index === 0"
              class="disabled:opacity-40"
              :aria-label="`上移第 ${index + 1} 条`"
              @click="moveLine(index, -1)"
            >
              上移
            </button>
            <button
              type="button"
              :disabled="index === lines.length - 1"
              class="disabled:opacity-40"
              :aria-label="`下移第 ${index + 1} 条`"
              @click="moveLine(index, 1)"
            >
              下移
            </button>
            <button
              v-if="index > 0"
              type="button"
              :aria-label="`将第 ${index + 1} 条合并到上一条`"
              @click="joinPrevious(index)"
            >
              合并到上一条
            </button>
          </div>
        </div>
        <div class="flex flex-wrap gap-3 text-primary-600 dark:text-primary-400">
          <button type="button" :disabled="usage.count >= MAX_SCREENSHOT_LINES" @click="addLine">再录一条</button>
          <button type="button" class="disabled:opacity-50" :disabled="!ready" @click="append">
            添加到下方文字并移除截图
          </button>
        </div>
      </template>
    </div>
  </section>
</template>
