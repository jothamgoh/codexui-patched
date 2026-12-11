<template>
  <BackgroundWorkMark v-if="state === 'background'" class="sidebar-status-glyph is-background" />
  <InboxGlyph v-else :state="state === 'working' ? 'working' : 'needs_ok'" class="sidebar-status-glyph" :class="`is-${state}`" />
</template>

<script setup lang="ts">
import BackgroundWorkMark from '../content/BackgroundWorkMark.vue'
import InboxGlyph from '../content/inbox/InboxGlyph.vue'

export type SidebarThreadGlyph = 'working' | 'needs_you' | 'background'

/**
 * A chat row's leading status mark, the inbox's at sidebar size: Duet's turning blue ring while
 * Claude works, amber when the chat needs you, and a still mark for background work.
 */
defineProps<{ state: SidebarThreadGlyph }>()
</script>

<style scoped>
span.sidebar-status-glyph,
span.sidebar-status-glyph :deep(svg) {
  width: 16px;
  height: 16px;
}

span.sidebar-status-glyph.is-working {
  color: var(--status-working);
}

span.sidebar-status-glyph.is-background {
  width: 10px;
  height: 10px;
  color: var(--text-tertiary);
}
</style>
