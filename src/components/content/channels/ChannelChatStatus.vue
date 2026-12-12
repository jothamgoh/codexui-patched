<template>
  <div class="channel-status" :class="{ 'is-failed': state.status === 'failed' }" role="status" aria-live="polite">
    <ChannelIcon :icon="channel.icon" :color="channel.color" size="large" tile />
    <template v-if="state.status === 'failed'">
      <h2 class="channel-status-title">{{ channel.name }} can’t open its chat</h2>
      <p class="channel-status-text">{{ state.error }}</p>
      <p class="channel-status-note">{{ wide ? 'Your other chats are in the sidebar, and Tasks still work.' : 'Your other chats are in Chats, and Tasks still work.' }}</p>
      <div class="channel-status-actions">
        <button type="button" class="channel-status-button is-primary" @click="emit('openChats')">
          <LaptopMinimal v-if="!wide" aria-hidden="true" />
          <SquarePen v-else aria-hidden="true" />
          {{ wide ? 'New chat' : 'Go to Chats' }}
        </button>
        <button type="button" class="channel-status-button" @click="emit('retry')">
          <RotateCw aria-hidden="true" />
          Try again
        </button>
        <button v-if="signInHint" type="button" class="channel-status-link" @click="emit('openAccounts')">Check the Claude sign-in</button>
      </div>
    </template>
    <template v-else>
      <h2 class="channel-status-title">{{ channel.name }}</h2>
      <p class="channel-status-text">
        <LoaderCircle class="channel-status-spinner" aria-hidden="true" />
        Opening the channel’s chat…
      </p>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { LaptopMinimal, LoaderCircle, RotateCw, SquarePen } from '@lucide/vue'
import type { ChannelChatState } from '../../../composables/useChannels'
import type { Channel } from '../../../types/channels'
import ChannelIcon from './ChannelIcon.vue'

/**
 * The Chat tab while a channel's chat is being opened, or when it could not be: a channel's chat
 * is a Claude chat, so with Claude signed out a channel that has none yet cannot start one. It
 * says so in the server's words and offers Chats, where every other chat still works.
 */
const props = defineProps<{
  channel: Channel
  state: Exclude<ChannelChatState, { status: 'ready' }>
  /** A wide screen lists the chats in its sidebar, so it offers a new chat instead of Chats. */
  wide?: boolean
}>()

const emit = defineEmits<{
  (event: 'retry'): void
  (event: 'openChats'): void
  (event: 'openAccounts'): void
}>()

/** A failure that sounds like the sign-in: offer the Accounts card. */
const signInHint = computed(() => props.state.status === 'failed' && /sign(ed)?[ -]?(in|out)|log(ged)?[ -]?(in|out)|auth/iu.test(props.state.error))
</script>

<style scoped>
.channel-status {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 0 28px 10vh;
  text-align: center;
}

.channel-status-title {
  margin: 6px 0 0;
  color: var(--text-primary);
  font-family: var(--font-serif);
  font-size: 26px;
  font-weight: 500;
  line-height: 1.2;
}

.channel-status-text {
  display: inline-flex;
  max-width: 360px;
  align-items: center;
  gap: 8px;
  margin: 0;
  color: var(--text-secondary);
  font-size: 16px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.channel-status-note {
  max-width: 340px;
  margin: 0;
  color: var(--text-tertiary);
  font-size: 14px;
  line-height: 1.45;
}

.channel-status-spinner {
  width: 18px;
  height: 18px;
  flex: none;
  animation: channel-status-spin 800ms linear infinite;
}

.channel-status-actions {
  display: flex;
  width: 100%;
  max-width: 340px;
  flex-direction: column;
  align-items: stretch;
  gap: 10px;
  margin-top: 10px;
}

.channel-status-button {
  display: inline-flex;
  min-height: 50px;
  align-items: center;
  justify-content: center;
  gap: 8px;
  border-radius: var(--radius-pill);
  box-shadow: inset 0 0 0 1px var(--border-strong);
  color: var(--text-primary);
  font-size: 16px;
  font-weight: 600;
}

.channel-status-button svg {
  width: 19px;
  height: 19px;
}

.channel-status-button.is-primary {
  background: var(--surface-inverse);
  box-shadow: none;
  color: var(--content-bg);
}

.channel-status-link {
  min-height: 44px;
  color: var(--text-secondary);
  font-size: 15px;
  text-decoration: underline;
  text-underline-offset: 3px;
}

.channel-status-button:focus-visible,
.channel-status-link:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@keyframes channel-status-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .channel-status-spinner {
    animation: none;
  }
}
</style>
