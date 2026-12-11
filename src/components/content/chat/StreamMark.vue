<script setup lang="ts">
/**
 * A mark between conversation rows, as in Claude Duet: a muted time label where
 * the chat picks up after a pause or on another day, and the orange wavy "New"
 * line above what arrived since Jo last read the chat.
 */
defineProps<{
  time: string
  isNew: boolean
}>()
</script>

<template>
  <li class="stream-mark" :class="{ 'has-new': isNew }">
    <p v-if="time" class="stream-mark-time">{{ time }}</p>
    <div v-if="isNew" class="stream-mark-new" data-new-divider role="separator" aria-label="New messages">
      <span class="stream-mark-wave" aria-hidden="true" />
      <span class="stream-mark-new-label">New</span>
    </div>
  </li>
</template>

<style scoped>
.stream-mark {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  width: 100%;
  max-width: var(--conversation-readable-width);
  margin: 4px auto 0;
  list-style: none;
}

.stream-mark-time {
  margin: 0;
  color: var(--text-tertiary);
  font-size: 0.8125rem;
  font-weight: 500;
  line-height: 1.3;
  font-variant-numeric: tabular-nums;
}

.stream-mark-new {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  color: var(--status-unread, var(--brand));
}

.stream-mark-wave {
  flex: 1;
  height: 8px;
  background: currentColor;
  -webkit-mask: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='16' height='8' viewBox='0 0 16 8'><path d='M0 4 Q4 0.5 8 4 T16 4' fill='none' stroke='black' stroke-width='1.5'/></svg>") repeat-x left center / 16px 8px;
  mask: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='16' height='8' viewBox='0 0 16 8'><path d='M0 4 Q4 0.5 8 4 T16 4' fill='none' stroke='black' stroke-width='1.5'/></svg>") repeat-x left center / 16px 8px;
}

.stream-mark-new-label {
  flex: none;
  font-size: 0.8125rem;
  font-weight: 600;
  line-height: 1;
  letter-spacing: 0.01em;
}
</style>
