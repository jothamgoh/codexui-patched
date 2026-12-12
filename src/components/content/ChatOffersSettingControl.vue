<script setup lang="ts">
import { computed, ref } from 'vue'
import { Repeat } from '@lucide/vue'
import { saveScheduleSettings } from '../../api/schedules'
import { useSchedules } from '../../composables/useSchedules'

/**
 * Whether chats may offer to repeat work they just did ("Should I send you a list like this every
 * morning?"), off until Jo switches it on. Repeats he asks for are set either way. Kept on this
 * computer, for every chat; a chat hears of a change on its next reply.
 */
const schedules = useSchedules()
const saving = ref(false)
const error = ref('')
const enabled = computed(() => schedules.snapshot.value?.settings.chatOffers === true)

async function changeSetting(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const next = input.checked
  input.checked = enabled.value
  if (saving.value) return
  saving.value = true
  error.value = ''
  try {
    await saveScheduleSettings({ chatOffers: next })
    await schedules.refresh()
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Couldn’t save the setting.'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="chat-offers-setting" data-chat-offers-setting>
    <label class="chat-offers-row">
      <Repeat aria-hidden="true" class="chat-offers-icon" />
      <span class="chat-offers-copy">
        <span class="chat-offers-title">Let chats offer to repeat work</span>
        <span class="chat-offers-description">{{ enabled ? 'On: a chat can ask to do a job again on a schedule' : 'Off: chats repeat work only when you ask' }}</span>
      </span>
      <input
        type="checkbox"
        role="switch"
        aria-label="Let chats offer to repeat work"
        :checked="enabled"
        :disabled="saving || !schedules.loaded.value || schedules.snapshot.value === null"
        @change="void changeSetting($event)"
      />
    </label>
    <p v-if="error || schedules.error.value" class="chat-offers-error" role="alert">{{ error || schedules.error.value }}</p>
  </div>
</template>

<style scoped>
@reference "../../style.css";
.chat-offers-setting { @apply w-full; }
.chat-offers-row { @apply flex min-h-11 cursor-pointer items-center gap-2.5 px-2.5 py-1.5; border-radius: 12px; color: var(--text-primary); }
.chat-offers-row:hover { background: var(--sidebar-row-hover); }
.chat-offers-icon { @apply size-[18px] shrink-0; color: var(--text-secondary); }
.chat-offers-copy { @apply flex min-w-0 flex-1 flex-col; }
.chat-offers-title { @apply text-sm leading-5; }
.chat-offers-description { @apply text-[11px] leading-4; color: var(--text-tertiary); }
.chat-offers-row input { @apply h-5 w-9 shrink-0 cursor-pointer appearance-none rounded-full bg-muted-foreground/35 p-0.5 transition-colors checked:bg-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-50; }
.chat-offers-row input::before { content: ''; @apply block size-4 rounded-full bg-background shadow-sm transition-transform; }
.chat-offers-row input:checked::before { transform: translateX(16px); }
.chat-offers-error { @apply px-2.5 pb-1 text-[11px] leading-4 text-destructive; }
</style>
