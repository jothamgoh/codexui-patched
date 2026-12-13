<script setup lang="ts">
import { computed } from 'vue'
import type { ChannelColor, ChannelIcon } from '../../../types/channels'

/**
 * The top of a check-in's reply, as Duet opens its morning brief: a small hand-drawn picture for
 * the channel (a plane for a trip, a sun for Everything) in the channel's colour, then the greeting
 * in bold (checkInGreetings).
 */
const props = defineProps<{ greeting: string; icon: ChannelIcon; color: ChannelColor }>()

/** Shapes in a 64 × 40 box: filled in the channel's colour, or lines only. */
type Shape = { d: string; fill?: boolean; dash?: boolean }

const SUN: Shape[] = [
  { d: 'M14 34c3-7 9-11 18-11s15 4 18 11', fill: true },
  { d: 'M32 9v-4M20.5 13.5l-2.8-2.8M43.5 13.5l2.8-2.8M15 23h-4M53 23h-4' },
  { d: 'M3 35c9-3 17-4 29-4s20 1 29 4' },
]

const DOODLES: Record<ChannelIcon, Shape[]> = {
  layers: SUN,
  plane: [
    { d: 'M4 34c4-3 8 0 12-3s7-1 10-4', dash: true },
    { d: 'M21 23c9-4 20-9 30-12 3-1 5 1 2 3-9 5-20 10-30 13-4 1-6-2-2-4z', fill: true },
    { d: 'M33 18l-5-9c-1-2 1-2.6 2.2-1.6L40 15', fill: true },
    { d: 'M35 21l3 10c.5 1.6-1.4 2-2.2 1L29 24', fill: true },
    { d: 'M23 22l-5-7c-.7-1.2.8-1.9 1.8-1l6 6' },
  ],
  briefcase: [
    { d: 'M12 15c0-2 1.5-3 3-3h34c1.5 0 3 1 3 3v17c0 1.6-1.4 3-3 3H15c-1.6 0-3-1.4-3-3z', fill: true },
    { d: 'M25 12v-3c0-1.2 1-2 2-2h10c1 0 2 .8 2 2v3' },
    { d: 'M12 22c13 3 27 3 40 0M30 21.5h4v4h-4z' },
  ],
  code: [
    { d: 'M14 9c0-1.5 1-2.5 2.5-2.5h31c1.5 0 2.5 1 2.5 2.5v19H14z', fill: true },
    { d: 'M7 30h50c0 2.4-1.6 4-4 4H11c-2.4 0-4-1.6-4-4z' },
    { d: 'M27 13l-5 4.5 5 4.5M37 13l5 4.5-5 4.5' },
  ],
  home: [
    { d: 'M14 20L32 6l18 14v13c0 1.2-.8 2-2 2H16c-1.2 0-2-.8-2-2z', fill: true },
    { d: 'M28 35v-9h8v9' },
    { d: 'M43 12V7h4v8M45 4c1-1.5 3-1.5 4-3' },
  ],
  heart: [
    { d: 'M32 35C20 27 13 21 13 14c0-4.5 3.5-8 8-8 4.5 0 7.5 2.6 11 6.5C35.5 8.6 38.5 6 43 6c4.5 0 8 3.5 8 8 0 7-7 13-19 21z', fill: true },
    { d: 'M54 4v5M51.5 6.5h5M8 28v4M6 30h4' },
  ],
  book: [
    { d: 'M32 10c-5-3-12-4-20-3v24c8-1 15 0 20 3z', fill: true },
    { d: 'M32 10c5-3 12-4 20-3v24c-8-1-15 0-20 3z', fill: true },
    { d: 'M17 14c3-.4 6 0 9 1M17 19c3-.4 6 0 9 1M38 15c3-1 6-1.4 9-1M38 20c3-1 6-1.4 9-1' },
  ],
  chart: [
    { d: 'M14 35V24h7v11M26 35V18h7v17M38 35V12h7v23', fill: true },
    { d: 'M8 35h48' },
    { d: 'M12 16c8-3 16-7 26-12M33 3.5l5.5.5-1.6 5' },
  ],
  sparkles: [
    { d: 'M24 6c1.5 7 4 10 11 11.5C28 19 25.5 22 24 29c-1.5-7-4-10-11-11.5C20 16 22.5 13 24 6z', fill: true },
    { d: 'M45 20c.8 4 2.3 5.7 6.3 6.5-4 .8-5.5 2.5-6.3 6.5-.8-4-2.3-5.7-6.3-6.5 4-.8 5.5-2.5 6.3-6.5z', fill: true },
    { d: 'M47 5v6M44 8h6' },
  ],
  leaf: [
    { d: 'M17 33C16 18 26 7 47 6c1 19-10 28-26 26', fill: true },
    { d: 'M13 37c7-9 16-17 27-24M27 25c-1-3-1-6 0-8M33 20c2 .5 5 .5 8-.5' },
  ],
  calendar: [
    { d: 'M13 10c0-1.5 1-2.5 2.5-2.5h33c1.5 0 2.5 1 2.5 2.5v23c0 1.5-1 2.5-2.5 2.5h-33C14 35.5 13 34.5 13 33z', fill: true },
    { d: 'M13 15.5h38M22 4.5v6M42 4.5v6' },
    { d: 'M24 25l5 4.5 11-10' },
  ],
  wallet: [
    { d: 'M10 13c0-2 1.6-3.5 3.5-3.5H48c1.6 0 3 1.4 3 3V33c0 1.6-1.4 3-3 3H13.5c-2 0-3.5-1.5-3.5-3.5z', fill: true },
    { d: 'M51 18H40c-2.5 0-4 1.7-4 4s1.5 4 4 4h11M41 22h.5' },
    { d: 'M14 9.5l23-5.5c2-.5 3.5.6 3.6 2.4L41 9.5' },
  ],
}

const shapes = computed(() => DOODLES[props.icon] ?? SUN)
</script>

<template>
  <div class="day-greeting" :class="`is-${color}`" data-day-greeting>
    <svg class="day-greeting-drawing" viewBox="0 0 64 40" aria-hidden="true">
      <path
        v-for="(shape, index) in shapes"
        :key="index"
        :d="shape.d"
        :class="{ 'is-filled': shape.fill, 'is-dashed': shape.dash }"
      />
    </svg>
    <p class="day-greeting-text">{{ greeting }}</p>
  </div>
</template>

<style scoped>
.day-greeting {
  --doodle-fill: #c96442;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  margin-bottom: 8px;
}

.day-greeting.is-orange { --doodle-fill: #d97757; }
.day-greeting.is-pink { --doodle-fill: #e2729f; }
.day-greeting.is-blue { --doodle-fill: #6d8fdc; }
.day-greeting.is-green { --doodle-fill: #6fb86b; }
.day-greeting.is-amber { --doodle-fill: #e0a03a; }
.day-greeting.is-purple { --doodle-fill: #8f7fd6; }
.day-greeting.is-grey { --doodle-fill: #a3a199; }

/* Duet's doodle: a soft fill in the channel's colour under quick pen lines. */
.day-greeting-drawing {
  width: 58px;
  height: 36px;
  overflow: visible;
}

.day-greeting-drawing path {
  fill: none;
  stroke: var(--text-primary);
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0.9;
}

.day-greeting-drawing path.is-filled {
  fill: var(--doodle-fill);
}

.day-greeting-drawing path.is-dashed {
  stroke-dasharray: 3 4;
  opacity: 0.6;
}

.day-greeting-text {
  margin: 0;
  color: var(--text-primary);
  font-size: 1rem;
  font-weight: 650;
  line-height: 1.45;
}
</style>
