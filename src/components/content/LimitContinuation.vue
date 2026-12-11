<template>
  <div class="limit-continuation" role="status">
    <div class="limit-continuation-inner">
      <span class="limit-continuation-text">Claude stopped at a usage limit. This chat continues by itself once usage is back, or press Continue.</span>
      <button class="limit-continuation-button" type="button" :disabled="sending" @click="onContinue">Continue</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'

const emit = defineEmits<{ continue: [] }>()

const sending = ref(false)

function onContinue(): void {
  sending.value = true
  emit('continue')
  // The banner disappears once the server reports the continuation started.
  setTimeout(() => { sending.value = false }, 3000)
}
</script>

<style scoped>
@reference "tailwindcss";

/* A calm amber card above the composer, like Duet's usage line but with its one action. */
.limit-continuation {
  @apply w-full mx-auto mb-2 px-3 sm:px-5;
  max-width: calc(var(--chat-column-width) + 2.5rem);
}

.limit-continuation-inner {
  @apply flex items-center gap-3 py-2 pl-4 pr-2;
  border-radius: 20px;
  background: color-mix(in srgb, var(--status-attention) 12%, var(--surface-card));
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--status-attention) 30%, transparent);
}

.limit-continuation-text {
  @apply min-w-0 flex-1 text-sm;
  color: var(--text-primary);
}

.limit-continuation-button {
  @apply shrink-0 rounded-full border-0 px-4 py-1.5 text-sm font-medium transition disabled:opacity-60;
  min-height: 36px;
  background: var(--text-primary);
  color: var(--content-bg);
}

.limit-continuation-button:hover:not(:disabled) {
  opacity: 0.88;
}

@media (max-width: 767px) {
  .limit-continuation {
    padding: 0 16px;
  }
}
</style>
