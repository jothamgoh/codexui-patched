<template>
  <BottomSheet
    :open="cardId !== ''"
    :title="item?.title || 'Card'"
    hide-header
    width="560px"
    max-height="90dvh"
    @update:open="!$event && close()"
  >
    <article class="card-sheet" data-inbox-card-sheet :data-card-id="cardId">
      <div class="card-sheet-head">
        <p class="card-sheet-kind">
          <template v-if="item">
            <span :class="`is-${kindTone}`">{{ headLabel }}</span>
            <span v-if="priorityLabel" class="card-sheet-priority" :class="`is-${item.priority}`"> · {{ priorityLabel }}</span>
          </template>
          <span v-else>Card</span>
        </p>
        <button type="button" class="card-sheet-close" aria-label="Close" @click="close">
          <X aria-hidden="true" />
        </button>
      </div>

      <template v-if="!item">
        <p class="card-sheet-missing" role="status">{{ loaded ? 'This card was already answered.' : 'Loading the card…' }}</p>
      </template>

      <template v-else>
        <h2 class="card-sheet-title">{{ item.title }}</h2>
        <p class="card-sheet-meta">
          <span>from</span>
          <button type="button" class="card-sheet-chat" @click="openChat">{{ chatTitle }}</button>
          <span aria-hidden="true">·</span>
          <time :datetime="item.createdAtIso" :title="formatDayTime(item.createdAtIso, { nowMs: now })">{{ ago(item.createdAtIso) }}</time>
        </p>

        <p v-if="snoozedUntil" class="card-sheet-notice">
          <AlarmClock aria-hidden="true" />
          <span>Not yet: back {{ snoozedUntil }}.</span>
          <button type="button" class="card-sheet-notice-action" :disabled="busy" @click="void wake()">Bring it back now</button>
        </p>
        <p v-else-if="item.status === 'withdrawn'" class="card-sheet-notice">
          <RefreshCw aria-hidden="true" />
          <span>The chat replaced this card with a newer one.</span>
          <button v-if="replacementId" type="button" class="card-sheet-notice-action" @click="openCard(replacementId)">Open the new card</button>
        </p>

        <!-- Rendered as the chat renders replies: raw HTML is escaped and links open in a new tab. -->
        <div class="card-sheet-summary" @click="onSummaryClick" v-html="summaryHtml" />

        <aside v-if="item.recommendation" class="card-sheet-recommendation">
          <p class="card-sheet-label"><ThumbsUp aria-hidden="true" />Recommendation</p>
          <p class="card-sheet-recommendation-text">{{ item.recommendation }}</p>
        </aside>

        <section v-if="evidence.length > 0" class="card-sheet-evidence" aria-label="Proof">
          <p class="card-sheet-label">Proof</p>
          <div v-if="images.length > 0" class="card-sheet-images" :class="{ 'is-single': images.length === 1 }">
            <button
              v-for="image in images"
              :key="image.key"
              type="button"
              class="card-sheet-image"
              :aria-label="`View ${image.label} full size`"
              @click="viewing = { src: image.src, label: image.label }"
            >
              <span class="card-sheet-image-frame">
                <img :src="image.src" :alt="image.label" loading="lazy" decoding="async">
              </span>
              <span class="card-sheet-image-label">{{ image.label }}</span>
            </button>
          </div>
          <ul v-if="files.length > 0 || links.length > 0" class="card-sheet-files">
            <li v-for="file in files" :key="file.key" class="card-sheet-file">
              <FileText class="card-sheet-file-icon" aria-hidden="true" />
              <span class="card-sheet-file-copy">
                <span class="card-sheet-file-name">{{ file.label }}</span>
                <span class="card-sheet-file-path" :title="file.path">{{ folderOf(file.path) }}</span>
              </span>
              <button type="button" class="card-sheet-file-action" :aria-label="`Copy the path of ${file.label}`" @click="void copyPath(file.path)">
                <Check v-if="copiedPath === file.path" aria-hidden="true" />
                <Copy v-else aria-hidden="true" />
              </button>
            </li>
            <li v-for="link in links" :key="link.key">
              <a class="card-sheet-file is-link" :href="link.url" target="_blank" rel="noopener noreferrer">
                <Link2 class="card-sheet-file-icon" aria-hidden="true" />
                <span class="card-sheet-file-copy">
                  <span class="card-sheet-file-name">{{ link.label }}</span>
                  <span v-if="link.host && link.host !== link.label" class="card-sheet-file-path">{{ link.host }}</span>
                </span>
                <ArrowUpRight class="card-sheet-file-go" aria-hidden="true" />
              </a>
            </li>
          </ul>
        </section>

        <template v-if="item.status === 'open'">
          <div v-if="item.kind === 'decision' && options.length > 0" class="card-sheet-options" role="group" aria-label="Options">
            <button
              v-for="option in options"
              :key="option.label"
              type="button"
              class="card-sheet-option"
              :aria-pressed="choice === option.label"
              :disabled="busy"
              @click="choice = choice === option.label ? '' : option.label"
            >
              <span class="card-sheet-option-mark" aria-hidden="true"><Check v-if="choice === option.label" /></span>
              <span class="card-sheet-option-label">{{ option.label }}</span>
              <span v-if="option.recommended" class="card-sheet-option-tag">Recommended</span>
            </button>
          </div>
          <div v-if="item.kind === 'decision'" class="card-sheet-note">
            <DictationField
              ref="noteField"
              v-model="note"
              multiline
              :label="notePlaceholder"
              rows="2"
              maxlength="8000"
              :placeholder="notePlaceholder"
              :disabled="busy"
              @busy-change="dictating = $event"
              @keydown.enter.meta.prevent="void submitPrimary()"
              @keydown.enter.ctrl.prevent="void submitPrimary()"
            />
          </div>
        </template>

        <footer v-if="item.status === 'open'" class="card-sheet-footer">
          <!-- What should change (or a reply to an FYI) sits by its button, in reach while the card above scrolls. -->
          <div v-if="(item.kind === 'review' || item.kind === 'fyi') && noteOpen" class="card-sheet-note is-in-footer">
            <DictationField
              ref="noteField"
              v-model="note"
              multiline
              :label="notePlaceholder"
              rows="2"
              maxlength="8000"
              :placeholder="notePlaceholder"
              :disabled="busy"
              @busy-change="dictating = $event"
              @keydown.enter.meta.prevent="void submitPrimary()"
              @keydown.enter.ctrl.prevent="void submitPrimary()"
            />
          </div>
          <p v-if="error" class="card-sheet-error" role="alert">{{ error }}</p>
          <div class="card-sheet-actions">
            <template v-if="item.kind === 'decision'">
              <button type="button" class="card-sheet-primary" :disabled="busy || dictating || !canSendDecision" @click="void sendDecision()">{{ busy ? 'Sending…' : 'Send' }}</button>
              <button v-if="options.length > 0" type="button" class="card-sheet-secondary" :disabled="busy || dictating" @click="void send({ verdict: 'reject', comment: note })">None of these</button>
            </template>
            <template v-else-if="item.kind === 'review'">
              <template v-if="noteOpen">
                <button type="button" class="card-sheet-primary" :disabled="busy || dictating" @click="void send({ verdict: 'changes', comment: note })">{{ busy ? 'Sending…' : 'Send' }}</button>
                <button type="button" class="card-sheet-secondary" :disabled="busy" @click="noteOpen = false; error = ''">Cancel</button>
              </template>
              <template v-else>
                <button type="button" class="card-sheet-primary" :disabled="busy" @click="void send({ verdict: 'approve' })">Approve</button>
                <button type="button" class="card-sheet-secondary" :disabled="busy" @click="openNote">Request changes</button>
              </template>
            </template>
            <button v-else type="button" class="card-sheet-primary" :disabled="busy || dictating" @click="void send({ verdict: 'ack', comment: note })">{{ note.trim() ? 'Send' : 'Got it' }}</button>
          </div>
          <div class="card-sheet-quiet">
            <button v-if="item.kind === 'review' && !noteOpen" type="button" class="card-sheet-quiet-button is-danger" :disabled="busy" @click="void send({ verdict: 'reject' })">Reject</button>
            <!-- An FYI needs no answer; a note, when Jo has one, goes back to the chat with his Got it. -->
            <button v-if="item.kind === 'fyi' && !noteOpen" type="button" class="card-sheet-quiet-button is-reply" :disabled="busy" @click="openNote">
              <MessageSquare aria-hidden="true" />Reply
            </button>
            <button type="button" class="card-sheet-quiet-button is-later" :aria-expanded="laterOpen" :disabled="busy" @click="laterOpen = !laterOpen">
              <AlarmClock aria-hidden="true" />Not yet
            </button>
          </div>
          <div v-if="laterOpen" class="card-sheet-later" role="group" aria-label="Put it off until">
            <button v-for="choice in snoozeChoices" :key="choice.label" type="button" class="card-sheet-later-choice" :disabled="busy" @click="void snoozeUntil(choice.untilIso)">
              <span>{{ choice.label }}</span>
              <span class="card-sheet-later-time">{{ choiceTime(choice.untilIso) }}</span>
            </button>
          </div>
        </footer>

        <footer v-else-if="item.status === 'resolved'" class="card-sheet-footer is-result" aria-live="polite">
          <p class="card-sheet-result">
            <CircleCheck class="card-sheet-result-icon" aria-hidden="true" />
            <span class="card-sheet-result-text">{{ inboxAnswerSummary(item) }}</span>
            <time class="card-sheet-result-time" :datetime="item.resolution.resolvedAtIso">{{ ago(item.resolution.resolvedAtIso) }}</time>
          </p>
          <p v-if="item.resolution.comment" class="card-sheet-result-comment">{{ item.resolution.comment }}</p>
          <p v-if="delivery.text" class="card-sheet-delivery" :data-tone="delivery.tone">
            <Send v-if="delivery.tone === 'sent'" aria-hidden="true" />
            <Clock v-else-if="delivery.tone === 'waiting'" aria-hidden="true" />
            <CircleAlert v-else aria-hidden="true" />
            <span>{{ delivery.text }}</span>
            <button v-if="delivery.tone === 'failed'" type="button" class="card-sheet-retry" :disabled="busy" @click="void retry()">{{ busy ? 'Retrying…' : 'Retry' }}</button>
          </p>
          <p v-if="delivery.detail" class="card-sheet-delivery-detail">{{ delivery.detail }}</p>
          <p v-if="error" class="card-sheet-error" role="alert">{{ error }}</p>
        </footer>

        <!-- The chat that asked closed it: who, and why, in place of the answers. -->
        <footer v-else-if="item.status === 'closed'" class="card-sheet-footer is-result" aria-live="polite">
          <p class="card-sheet-result is-closed">
            <CircleCheck class="card-sheet-result-icon" aria-hidden="true" />
            <span class="card-sheet-result-text">{{ closedBy }}<span class="card-sheet-result-why"> · {{ item.reason }}</span></span>
            <time class="card-sheet-result-time" :datetime="item.closedAtIso" :title="formatDayTime(item.closedAtIso, { nowMs: now })">{{ ago(item.closedAtIso) }}</time>
          </p>
        </footer>
      </template>
    </article>
    <InboxImageViewer :image="viewing" @close="viewing = null" />
  </BottomSheet>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { AlarmClock, ArrowUpRight, Check, CircleAlert, CircleCheck, Clock, Copy, FileText, Link2, MessageSquare, RefreshCw, Send, ThumbsUp, X } from '@lucide/vue'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import { useInboxCards } from '../../../composables/useInboxCards'
import { useRelativeTimeClock } from '../../../composables/useRelativeTimeClock'
import type { InboxAnswer } from '../../../types/inbox'
import type { UiThread } from '../../../types/codex'
import { notYetChoices } from '../../../utils/inbox'
import {
  decisionCanSend,
  inboxAnswerSummary,
  inboxClosedBy,
  inboxDeliveryView,
  inboxEvidenceViews,
  inboxPriorityLabel,
  INBOX_KIND_LABELS,
  INBOX_NEED_LABELS,
  orderedInboxOptions,
} from '../../../utils/inboxCards'
import { activityThreadTitle } from '../../../utils/notificationActivity'
import { capitalized, formatDayTime, formatTimeAgo, formatWhen } from '../../../utils/relativeTime'
import { renderChatMarkdown } from '../chat/chatMarkdown'
import { copyText } from '../chat/clipboard'
import { handleCodeBlockClick } from '../chat/markdownBlocks'
import DictationField from '../DictationField.vue'
import InboxImageViewer from './InboxImageViewer.vue'

/**
 * One card, as Duet's task details: what it needs from Jo, the chat that posted it, the summary
 * as the chat renders replies, the recommendation, the proof, and the answers its kind offers.
 * After an answer it shows how the answer is getting back to the chat; a card its chat closed says
 * so and why ("Closed by Everything · You answered in chat") in place of the answers. A card the
 * inbox no longer holds reads "This card was already answered".
 */
const props = defineProps<{ threads: UiThread[] }>()
const emit = defineEmits<{ (event: 'openChat', threadId: string): void }>()

const inbox = useInboxCards()
const now = useRelativeTimeClock()
const cardId = inbox.sheetCardId
const loaded = inbox.loaded
const item = computed(() => cardId.value ? inbox.itemById(cardId.value) : undefined)

const choice = ref('')
const note = ref('')
const noteOpen = ref(false)
const laterOpen = ref(false)
const busy = ref(false)
const error = ref('')
const copiedPath = ref('')
const viewing = ref<{ src: string; label: string } | null>(null)
const noteField = ref<InstanceType<typeof DictationField> | null>(null)
/** The note's mic is recording or transcribing: sending now would leave its words behind. */
const dictating = ref(false)

watch(note, () => void nextTick(fit), { flush: 'post' })

watch(cardId, () => {
  choice.value = ''
  note.value = ''
  noteOpen.value = false
  laterOpen.value = false
  busy.value = false
  error.value = ''
  viewing.value = null
})

/** An open card says what it needs ("Needs input"); an answered or replaced one, what it was ("Question"). */
const headLabel = computed(() => item.value ? (item.value.status === 'open' ? INBOX_NEED_LABELS : INBOX_KIND_LABELS)[item.value.kind] : '')
const kindTone = computed(() => {
  const kind = item.value?.status === 'open' ? item.value.kind : undefined
  return kind === 'decision' ? 'attention' : kind === 'review' ? 'ready' : 'quiet'
})
const priorityLabel = computed(() => item.value ? inboxPriorityLabel(item.value.priority) : '')
/** The chat that posted the card, by name; '' when it has none. */
const postingChat = computed(() => {
  const card = item.value
  if (!card) return ''
  const thread = props.threads.find((entry) => entry.id === card.threadId)
  return thread ? activityThreadTitle(thread) : card.threadTitle.trim()
})
const chatTitle = computed(() => postingChat.value || 'the chat')
const closedBy = computed(() => inboxClosedBy(postingChat.value))
const summaryHtml = computed(() => renderChatMarkdown(item.value?.summary ?? ''))
const evidence = computed(() => inboxEvidenceViews(item.value?.evidence ?? []))
const images = computed(() => evidence.value.flatMap((view) => view.kind === 'image' ? [view] : []))
const files = computed(() => evidence.value.flatMap((view) => view.kind === 'file' ? [view] : []))
const links = computed(() => evidence.value.flatMap((view) => view.kind === 'link' ? [view] : []))
const options = computed(() => item.value?.kind === 'decision' ? orderedInboxOptions(item.value.options, item.value.recommendation) : [])
const snoozedUntil = computed(() => {
  const card = item.value
  if (card?.status !== 'open') return ''
  const until = Date.parse(card.snoozedUntilIso)
  return Number.isFinite(until) && until > now.value ? formatWhen(card.snoozedUntilIso, now.value) : ''
})
const replacementId = computed(() => {
  const card = item.value
  return card?.status === 'withdrawn' && card.replacedById && inbox.itemById(card.replacedById) ? card.replacedById : ''
})
const delivery = computed(() => item.value?.status === 'resolved' ? inboxDeliveryView(item.value.delivery) : { tone: 'none' as const, text: '', detail: '' })
/** Not yet's choices, as a task's ⋯ offers them; a card put off waits in Tasks' Later until then. */
const snoozeChoices = computed(() => notYetChoices(new Date(now.value)))
/** A decision takes a note with its option, or words alone in place of one. A review's note asks what should change. */
const notePlaceholder = computed(() => {
  if (item.value?.kind === 'review') return 'What should change?'
  if (item.value?.kind === 'fyi') return 'Reply to the chat (optional)'
  return options.value.length > 0 ? 'Add a note, or type your own answer' : 'Type your answer'
})
const canSendDecision = computed(() => decisionCanSend(choice.value, note.value))

/** "12 min ago", as Chats rows say it. */
function ago(iso: string): string {
  return formatTimeAgo(iso, now.value)
}

/** A snooze choice's time; its label already names the day. */
/** When a choice brings the card back: "6:00 PM" today, "Tomorrow 9:00 AM", "Sat 9:00 AM". */
function choiceTime(iso: string): string {
  return capitalized(formatWhen(iso, now.value))
}

function folderOf(path: string): string {
  const parts = path.split(/[\\/]/u).filter(Boolean)
  return parts.length > 1 ? parts.slice(-3, -1).join('/') : path
}

function close(): void {
  inbox.closeCard()
}

function openCard(id: string): void {
  inbox.openCard(id)
}

function openChat(): void {
  const card = item.value
  if (!card) return
  close()
  emit('openChat', card.threadId)
}

/** The note grows with its text, typed or dictated, up to 240 px. */
function fit(): void {
  const field = noteField.value?.field()
  if (!field) return
  field.style.height = 'auto'
  field.style.height = `${Math.min(field.scrollHeight, 240).toString()}px`
}

async function run(action: () => Promise<void>): Promise<boolean> {
  if (busy.value) return false
  busy.value = true
  error.value = ''
  try {
    await action()
    return true
  } catch (caught) {
    error.value = caught instanceof Error ? caught.message : 'Something went wrong. Try again.'
    return false
  } finally {
    busy.value = false
  }
}

async function send(answer: InboxAnswer): Promise<void> {
  const card = item.value
  if (!card || dictating.value) return
  const comment = answer.comment?.trim()
  await run(() => inbox.answer(card.id, { ...answer, ...(comment ? { comment } : { comment: '' }) }))
}

function sendDecision(): Promise<void> {
  if (!canSendDecision.value) return Promise.resolve()
  return choice.value
    ? send({ verdict: 'choose', choice: choice.value, comment: note.value })
    : send({ verdict: 'choose', comment: note.value })
}

/** ⌘↵ in the note sends what the main button would. */
function submitPrimary(): Promise<void> {
  const card = item.value
  if (card?.kind === 'decision') return sendDecision()
  if (card?.kind === 'review' && noteOpen.value) return send({ verdict: 'changes', comment: note.value })
  if (card?.kind === 'fyi') return send({ verdict: 'ack', comment: note.value })
  return Promise.resolve()
}

async function openNote(): Promise<void> {
  noteOpen.value = true
  error.value = ''
  await nextTick()
  noteField.value?.focus()
}

async function snoozeUntil(untilIso: string): Promise<void> {
  const card = item.value
  if (card && await run(() => inbox.snooze(card.id, untilIso))) close()
}

async function wake(): Promise<void> {
  const card = item.value
  if (card) await run(() => inbox.snooze(card.id, ''))
}

async function retry(): Promise<void> {
  const card = item.value
  if (card) await run(() => inbox.retry(card.id))
}

async function copyPath(path: string): Promise<void> {
  await copyText(path)
  copiedPath.value = path
  window.setTimeout(() => {
    if (copiedPath.value === path) copiedPath.value = ''
  }, 1500)
}

function onSummaryClick(event: MouseEvent): void {
  handleCodeBlockClick(event)
}
</script>

<style scoped>
.card-sheet {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 0 4px;
}

.card-sheet-head {
  display: flex;
  min-height: 40px;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: -10px;
}

.card-sheet-kind {
  margin: 0;
  color: var(--text-tertiary);
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
}

.is-attention {
  color: var(--status-attention);
}

.is-ready {
  color: var(--status-ready);
}

.is-quiet {
  color: var(--text-tertiary);
}

.card-sheet-priority.is-urgent {
  color: var(--status-danger);
}

.card-sheet-priority.is-high {
  color: var(--status-attention);
}

.card-sheet-close {
  display: inline-flex;
  width: 44px;
  height: 44px;
  flex: none;
  align-items: center;
  justify-content: center;
  margin: -2px -10px -2px 0;
  border-radius: var(--radius-pill);
  color: var(--text-primary);
}

.card-sheet-close svg {
  width: 22px;
  height: 22px;
}

.card-sheet-close:active {
  background: var(--surface-hover);
}

.card-sheet-title {
  margin: 0;
  color: var(--text-primary);
  font-size: 23px;
  font-weight: 600;
  line-height: 1.28;
  letter-spacing: -0.01em;
  overflow-wrap: anywhere;
}

.card-sheet-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 5px;
  margin: -6px 0 0;
  color: var(--text-tertiary);
  font-size: 15px;
  line-height: 22px;
}

.card-sheet-chat {
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  color: var(--text-secondary);
  text-decoration: underline;
  text-decoration-color: var(--border-strong);
  text-underline-offset: 3px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* A taller target than the line it sits on. */
.card-sheet-chat {
  padding: 11px 0;
  margin: -11px 0;
}

.card-sheet-missing {
  margin: 18px 0 28px;
  color: var(--text-secondary);
  font-size: 17px;
  line-height: 1.45;
}

.card-sheet-notice {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  margin: 0;
  padding: 10px 14px;
  border-radius: 16px;
  background: var(--surface-card);
  color: var(--text-secondary);
  font-size: 15px;
  line-height: 20px;
}

.card-sheet-notice svg {
  width: 17px;
  height: 17px;
  flex: none;
  color: var(--text-tertiary);
}

.card-sheet-notice-action {
  min-height: 44px;
  margin-block: -8px;
  margin-left: auto;
  color: var(--text-primary);
  font-weight: 600;
}

.card-sheet-summary {
  color: var(--text-primary);
  font-size: 16px;
  line-height: 1.55;
  overflow-wrap: anywhere;
  user-select: text;
}

.card-sheet-summary :deep(> :first-child) {
  margin-top: 0;
}

.card-sheet-summary :deep(> :last-child) {
  margin-bottom: 0;
}

.card-sheet-summary :deep(p),
.card-sheet-summary :deep(ul),
.card-sheet-summary :deep(ol) {
  margin: 0 0 0.75em;
}

.card-sheet-summary :deep(:is(ul, ol)) {
  padding-left: 1.3em;
}

.card-sheet-summary :deep(ul) {
  list-style: disc;
}

.card-sheet-summary :deep(ol) {
  list-style: decimal;
}

.card-sheet-summary :deep(li) {
  margin: 0.2em 0;
}

.card-sheet-summary :deep(li::marker) {
  color: var(--text-tertiary);
}

.card-sheet-summary :deep(:is(h1, h2, h3, h4)) {
  margin: 1em 0 0.4em;
  font-size: 1.05em;
  font-weight: 600;
  line-height: 1.35;
}

.card-sheet-summary :deep(strong) {
  font-weight: 600;
}

.card-sheet-summary :deep(a) {
  color: inherit;
  text-decoration: underline;
  text-decoration-color: var(--border-strong);
  text-underline-offset: 3px;
}

.card-sheet-summary :deep(:not(pre) > code) {
  padding: 0.1em 0.35em;
  border-radius: 6px;
  background: var(--code-inline-bg);
  font-size: 0.9em;
}

.card-sheet-summary :deep(blockquote) {
  margin: 0 0 0.75em;
  padding-left: 12px;
  border-left: 3px solid var(--border-strong);
  color: var(--text-secondary);
}

.card-sheet-summary :deep(img) {
  max-width: 100%;
  border-radius: 12px;
}

.card-sheet-label {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 0 8px;
  color: var(--text-tertiary);
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
}

.card-sheet-label svg {
  width: 15px;
  height: 15px;
}

.card-sheet-recommendation {
  padding: 12px 16px 14px;
  border-radius: 18px;
  background: var(--surface-card);
}

html[data-theme='light'] .card-sheet-recommendation {
  box-shadow: inset 0 0 0 1px var(--border-subtle);
}

.card-sheet-recommendation .card-sheet-label svg {
  color: var(--status-attention);
}

.card-sheet-recommendation .card-sheet-label {
  margin-bottom: 4px;
}

.card-sheet-recommendation-text {
  margin: 0;
  color: var(--text-primary);
  font-size: 16px;
  line-height: 1.5;
  overflow-wrap: anywhere;
  user-select: text;
}

.card-sheet-images {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.card-sheet-images.is-single {
  grid-template-columns: minmax(0, 1fr);
}

.card-sheet-image {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 6px;
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}

.card-sheet-image-frame {
  position: relative;
  display: block;
  width: 100%;
  aspect-ratio: 16 / 10;
  overflow: hidden;
  border-radius: 14px;
  background: var(--surface-card);
}

.card-sheet-image-frame::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  box-shadow: inset 0 0 0 1px var(--border-soft);
  pointer-events: none;
}

.card-sheet-images.is-single .card-sheet-image-frame {
  aspect-ratio: 16 / 9;
}

.card-sheet-image img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: top center;
}

.card-sheet-image-label {
  overflow: hidden;
  color: var(--text-tertiary);
  font-size: 13px;
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.card-sheet-image:active .card-sheet-image-frame {
  opacity: 0.85;
}

.card-sheet-files {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 10px 0 0;
  padding: 0;
  list-style: none;
}

.card-sheet-images + .card-sheet-files {
  margin-top: 12px;
}

.card-sheet-label + .card-sheet-files {
  margin-top: 0;
}

.card-sheet-file {
  display: flex;
  min-height: 52px;
  align-items: center;
  gap: 12px;
  padding: 4px 4px 4px 12px;
  border-radius: 14px;
  background: var(--surface-card);
  color: var(--text-primary);
}

.card-sheet-file.is-link {
  padding-right: 14px;
  text-decoration: none;
}

.card-sheet-file-icon {
  width: 18px;
  height: 18px;
  flex: none;
  color: var(--text-tertiary);
}

.card-sheet-file-copy {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
}

.card-sheet-file-name,
.card-sheet-file-path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.card-sheet-file-name {
  font-size: 15px;
  font-weight: 500;
  line-height: 20px;
}

.card-sheet-file-path {
  color: var(--text-tertiary);
  font-size: 13px;
  line-height: 18px;
}

.card-sheet-file-action {
  display: inline-flex;
  width: 44px;
  height: 44px;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: 12px;
  color: var(--text-secondary);
}

.card-sheet-file-action svg,
.card-sheet-file-go {
  width: 17px;
  height: 17px;
  flex: none;
}

.card-sheet-file-go {
  color: var(--text-tertiary);
}

.card-sheet-options {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.card-sheet-option {
  display: flex;
  min-height: 52px;
  align-items: center;
  gap: 12px;
  padding: 8px 14px;
  border-radius: 16px;
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1px var(--border-subtle);
  color: var(--text-primary);
  font-size: 16px;
  line-height: 22px;
  text-align: left;
  -webkit-tap-highlight-color: transparent;
}

.card-sheet-option[aria-pressed='true'] {
  box-shadow: inset 0 0 0 2px var(--text-primary);
}

.card-sheet-option-mark {
  display: inline-flex;
  width: 22px;
  height: 22px;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  box-shadow: inset 0 0 0 1.5px var(--border-strong);
}

.card-sheet-option[aria-pressed='true'] .card-sheet-option-mark {
  background: var(--surface-inverse);
  box-shadow: none;
  color: var(--content-bg);
}

.card-sheet-option-mark svg {
  width: 14px;
  height: 14px;
  stroke-width: 3;
}

.card-sheet-option-label {
  min-width: 0;
  flex: 1;
  overflow-wrap: anywhere;
}

.card-sheet-option-tag {
  flex: none;
  padding: 2px 8px;
  border-radius: var(--radius-pill);
  background: color-mix(in srgb, var(--status-attention) 16%, transparent);
  color: var(--status-attention);
  font-size: 12px;
  font-weight: 600;
  line-height: 18px;
}

/* The note: a rounded field with CodexUI's mic at its top right, as in the composer. */
.card-sheet-note {
  width: 100%;
}

.card-sheet-note :deep([data-dictation-target]) {
  width: 100%;
  /* Two lines to start, inviting more than a word. */
  min-height: 72px;
  padding: 14px 52px 14px 16px;
  border: 0;
  border-radius: 16px;
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1px var(--border-subtle);
  color: var(--text-primary);
  font-size: 16px;
  line-height: 22px;
  resize: none;
}

.card-sheet-note.is-in-footer {
  margin-bottom: 8px;
}

.card-sheet-note :deep([data-dictation-target]::placeholder) {
  color: var(--text-faint);
}

.card-sheet-note :deep([data-dictation-target]:focus),
.card-sheet-note :deep([data-dictation-target]:focus-visible) {
  outline: none;
  box-shadow: inset 0 0 0 1.5px var(--text-tertiary);
}

.card-sheet-note :deep(.dictation-field-mic) {
  top: 4px;
  right: 4px;
  width: 44px;
  height: 44px;
  border-radius: var(--radius-pill);
  color: var(--text-secondary);
}

.card-sheet-note :deep(.dictation-field-mic svg) {
  width: 21px;
  height: 21px;
}

.card-sheet-note :deep(.dictation-field-status) {
  padding: 0 6px;
  font-size: 13px;
}

/* The answers stay in reach at the foot of the sheet while the card above scrolls. */
.card-sheet-footer {
  position: sticky;
  z-index: 1;
  bottom: -16px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0 -4px -16px;
  padding: 14px 4px 16px;
  background: var(--surface-sheet);
  box-shadow: 0 -14px 14px -6px var(--surface-sheet);
}

.card-sheet-actions {
  display: flex;
  gap: 10px;
}

.card-sheet-primary,
.card-sheet-secondary {
  display: inline-flex;
  min-height: 50px;
  align-items: center;
  justify-content: center;
  padding: 0 20px;
  border-radius: var(--radius-pill);
  font-size: 16px;
  font-weight: 600;
  -webkit-tap-highlight-color: transparent;
}

.card-sheet-primary {
  flex: 1;
  background: var(--surface-inverse);
  color: var(--content-bg);
}

.card-sheet-secondary {
  flex: none;
  box-shadow: inset 0 0 0 1px var(--border-strong);
  color: var(--text-primary);
}

.card-sheet-primary:disabled,
.card-sheet-secondary:disabled,
.card-sheet-quiet-button:disabled,
.card-sheet-later-choice:disabled {
  opacity: 0.45;
}

.card-sheet-primary:active:not(:disabled) {
  opacity: 0.85;
}

.card-sheet-secondary:active:not(:disabled),
.card-sheet-quiet-button:active:not(:disabled),
.card-sheet-later-choice:active:not(:disabled),
.card-sheet-file-action:active,
.card-sheet-option:active {
  background: var(--surface-hover);
}

.card-sheet-quiet {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.card-sheet-quiet-button {
  display: inline-flex;
  min-height: 44px;
  align-items: center;
  gap: 6px;
  padding: 0 12px;
  border-radius: var(--radius-pill);
  color: var(--text-secondary);
  font-size: 15px;
  font-weight: 500;
}

.card-sheet-quiet-button svg {
  width: 17px;
  height: 17px;
}

.card-sheet-quiet-button.is-danger,
.card-sheet-quiet-button.is-reply {
  margin-left: -12px;
}

.card-sheet-quiet-button.is-danger {
  color: var(--status-danger);
}

.card-sheet-quiet-button.is-later {
  margin-left: auto;
  margin-right: -12px;
}

.card-sheet-later {
  display: flex;
  flex-direction: column;
  padding: 4px;
  border-radius: 18px;
  background: var(--surface-card);
}

html[data-theme='light'] .card-sheet-later {
  box-shadow: inset 0 0 0 1px var(--border-subtle);
}

.card-sheet-later-choice {
  display: flex;
  min-height: 48px;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 14px;
  border-radius: 14px;
  color: var(--text-primary);
  font-size: 16px;
  font-weight: 500;
}

.card-sheet-later-time {
  color: var(--text-tertiary);
  font-weight: 400;
}

.card-sheet-error {
  margin: 0 0 6px;
  color: var(--status-danger);
  font-size: 15px;
  line-height: 20px;
}

.card-sheet-footer.is-result {
  gap: 6px;
  padding-top: 16px;
}

.card-sheet-result {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0;
  font-size: 17px;
  font-weight: 600;
  line-height: 24px;
}

.card-sheet-result-icon {
  width: 22px;
  height: 22px;
  flex: none;
  color: var(--status-ready);
}

.card-sheet-result-text {
  min-width: 0;
  flex: 1;
  overflow-wrap: anywhere;
}

.card-sheet-result-time {
  flex: none;
  color: var(--text-tertiary);
  font-size: 14px;
  font-weight: 400;
}

/* A card its chat closed reads quietly: a grey check, and why in plain weight. */
.card-sheet-result.is-closed .card-sheet-result-icon {
  color: var(--text-tertiary);
}

.card-sheet-result-why {
  color: var(--text-secondary);
  font-weight: 400;
}

.card-sheet-result-comment {
  margin: 0 0 0 32px;
  padding-left: 12px;
  border-left: 3px solid var(--border-strong);
  color: var(--text-secondary);
  font-size: 15px;
  line-height: 1.45;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.card-sheet-delivery {
  display: flex;
  min-height: 44px;
  align-items: center;
  gap: 8px;
  margin: 0 0 0 32px;
  color: var(--text-secondary);
  font-size: 15px;
  line-height: 20px;
}

.card-sheet-delivery svg {
  width: 16px;
  height: 16px;
  flex: none;
}

.card-sheet-delivery[data-tone='sent'] svg {
  color: var(--status-ready);
}

.card-sheet-delivery[data-tone='waiting'] svg {
  color: var(--status-working);
}

.card-sheet-delivery[data-tone='failed'] {
  color: var(--status-danger);
}

.card-sheet-retry {
  min-height: 40px;
  margin-left: auto;
  padding: 0 18px;
  border-radius: var(--radius-pill);
  background: var(--surface-inverse);
  color: var(--content-bg);
  font-weight: 600;
}

.card-sheet-delivery-detail {
  margin: -6px 0 0 32px;
  color: var(--text-tertiary);
  font-size: 14px;
  line-height: 20px;
  overflow-wrap: anywhere;
}

.card-sheet-close:focus-visible,
.card-sheet-chat:focus-visible,
.card-sheet-notice-action:focus-visible,
.card-sheet-image:focus-visible,
.card-sheet-file:focus-visible,
.card-sheet-file-action:focus-visible,
.card-sheet-option:focus-visible,
.card-sheet-primary:focus-visible,
.card-sheet-secondary:focus-visible,
.card-sheet-quiet-button:focus-visible,
.card-sheet-later-choice:focus-visible,
.card-sheet-retry:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .card-sheet-close:hover,
  .card-sheet-secondary:hover:not(:disabled),
  .card-sheet-quiet-button:hover:not(:disabled),
  .card-sheet-later-choice:hover:not(:disabled),
  .card-sheet-file-action:hover,
  .card-sheet-file.is-link:hover {
    background: var(--surface-hover);
  }

  .card-sheet-option:hover:not(:disabled) {
    background: var(--surface-hover);
  }

  .card-sheet-primary:hover:not(:disabled),
  .card-sheet-retry:hover:not(:disabled) {
    opacity: 0.9;
  }

  .card-sheet-chat:hover {
    color: var(--text-primary);
  }
}

@media (min-width: 768px) {
  .card-sheet {
    padding: 4px 8px 0;
  }

  .card-sheet-title {
    font-size: 22px;
  }
}
</style>
