<template>
  <div class="inbox-row">
    <button class="inbox-row-main" type="button" @click="emit('open')">
      <InboxGlyph :state="state" class="inbox-row-glyph" />
      <span class="inbox-row-copy">
        <span class="inbox-row-top">
          <span class="inbox-row-title">{{ title }}</span>
          <span class="inbox-row-when">
            <span v-if="unread" class="inbox-row-dot" />
            <span v-if="unread" class="sr-only">Unread,</span>
            <span>{{ time }}</span>
          </span>
        </span>
        <span class="inbox-row-line">
          <span class="inbox-row-line-text">
            <span class="inbox-row-state" :class="`is-${tone}`">{{ stateLabel }}</span>
            <template v-if="context"><span class="inbox-row-sep" aria-hidden="true"> · </span><span class="inbox-row-context">{{ context }}</span></template>
            <template v-if="update"><span class="inbox-row-sep" aria-hidden="true"> · </span><span>{{ update }}</span></template>
          </span>
          <TaskChannelTag v-if="channel" :channel="channel" />
        </span>
      </span>
    </button>
    <slot />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { Channel } from '../../../types/channels'
import { TASK_STATE_TONES, type TaskState } from '../../../utils/taskStates'
import TaskChannelTag from '../tasks/TaskChannelTag.vue'
import InboxGlyph from './InboxGlyph.vue'

/**
 * A card's row in Tasks, in Claude Duet's style: a status glyph, the title on up to two lines with
 * its time, then "<state> · <latest update>". A tap opens the card; what it can answer in place,
 * such as a decision's options, goes in the default slot under it.
 */
const props = withDefaults(defineProps<{
  state: TaskState
  stateLabel: string
  title: string
  update?: string
  /** What the row belongs to, named before the update. */
  context?: string
  time: string
  unread?: boolean
  /** On Everything's Tasks list, the channel of a card from another channel, at the end of its line. */
  channel?: Pick<Channel, 'name' | 'icon' | 'color'> | null
}>(), { update: '', context: '', unread: false, channel: null })

const emit = defineEmits<{ (event: 'open'): void }>()

const tone = computed(() => TASK_STATE_TONES[props.state])
</script>

<style scoped>
.inbox-row {
  position: relative;
  overflow: hidden;
  -webkit-touch-callout: none;
  user-select: none;
}

.inbox-row-main {
  display: flex;
  width: 100%;
  align-items: flex-start;
  gap: 14px;
  padding: 12px 16px;
  text-align: left;
  color: var(--text-primary);
  -webkit-tap-highlight-color: transparent;
  transition: background-color 120ms ease;
}

.inbox-row-main:active {
  background: var(--surface-hover);
}

.inbox-row-main:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.inbox-row-glyph {
  margin-top: 1px;
}

.inbox-row-copy {
  display: block;
  min-width: 0;
  flex: 1;
}

.inbox-row-top {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.inbox-row-title {
  display: -webkit-box;
  min-width: 0;
  flex: 1;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  font-size: var(--inbox-title-size, 17px);
  font-weight: 600;
  line-height: 22px;
  letter-spacing: -0.005em;
  overflow-wrap: anywhere;
}

.inbox-row-when {
  display: inline-flex;
  height: 22px;
  flex: none;
  align-items: center;
  gap: 8px;
  color: var(--text-tertiary);
  font-size: var(--inbox-line-size, 15px);
  font-variant-numeric: tabular-nums;
}

.inbox-row-dot {
  width: 8px;
  height: 8px;
  border-radius: var(--radius-pill);
  background: var(--status-unread);
}

/* One line, faded out at the end like Duet's, rather than cut with an ellipsis. */
.inbox-row-line {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 3px;
  color: var(--text-tertiary);
  font-size: var(--inbox-line-size, 15px);
  line-height: 20px;
}

.inbox-row-line-text {
  display: block;
  min-width: 0;
  flex: 1;
  overflow: hidden;
  white-space: nowrap;
  -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 36px), transparent);
  mask-image: linear-gradient(to right, #000 calc(100% - 36px), transparent);
}

.inbox-row-context {
  color: var(--text-secondary);
}

.inbox-row-state.is-working {
  color: var(--status-working, #6da7ec);
}

.inbox-row-state.is-ready {
  color: var(--status-ready);
}

.inbox-row-state.is-attention {
  color: var(--status-attention);
}

.inbox-row-state.is-danger {
  color: var(--status-danger);
}

@media (hover: hover) and (pointer: fine) {
  .inbox-row-main:hover {
    background: var(--surface-hover);
  }
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
</style>
