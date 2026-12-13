<script setup lang="ts">
/**
 * One quiet centred line in a conversation, as Duet marks a new day: the time where a chat picks up
 * ("Today 4:15 PM"), and what happened without anyone writing ("Continued after a restart").
 */
defineProps<{ text: string }>()
</script>

<template>
  <p class="quiet-line" data-quiet-line>{{ text }}</p>
</template>

<style scoped>
.quiet-line {
  align-self: center;
  max-width: 100%;
  margin: 0;
  color: var(--text-tertiary);
  font-size: 0.8125rem;
  font-weight: 500;
  line-height: 1.3;
  text-align: center;
  text-wrap: balance;
}
</style>
