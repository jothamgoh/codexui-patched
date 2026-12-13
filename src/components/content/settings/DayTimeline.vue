<template>
  <figure class="day-timeline" role="img" :aria-label="summary">
    <div class="day-band">
      <div v-for="(segment, index) in daySegments" :key="`day-${index}`" class="day-band-day" :style="span(segment)" />
      <div v-for="(segment, index) in quietSegments" :key="`quiet-${index}`" class="day-band-quiet" :style="span(segment)">
        <Moon v-if="segment[1] - segment[0] > 0.06" class="day-band-moon" aria-hidden="true" />
      </div>
      <span v-for="edge in edges" :key="edge" class="day-band-edge" :style="{ left: percent(edge) }" aria-hidden="true" />
      <div v-if="briefAt !== null" class="day-band-brief" :class="{ 'is-flipped': briefAt > 0.62 }" :style="{ left: percent(briefAt) }">
        <Sun class="day-band-sun" aria-hidden="true" />
        <span>Morning brief</span>
      </div>
      <div v-if="checkIns" class="day-band-check-ins" :style="span(checkIns)">Check-ins</div>
    </div>
    <div class="day-hours" aria-hidden="true">
      <span v-for="(label, index) in HOURS" :key="label" :style="{ left: percent(index / HOURS.length) }">{{ label }}</span>
    </div>
  </figure>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { Moon, Sun } from '@lucide/vue'
import { clockLabel, clockMinutes, type QuietHours } from '../../../utils/morningBrief'

/**
 * Claude Duet's day on the quiet hours page: a band from 4 AM round to 4 AM, quiet hours in blue
 * with a moon, the morning brief marked where it comes, and check-ins across the waking day.
 */
const props = defineProps<{
  quiet: QuietHours | null
  /** The brief's time as a time field holds it ("08:00"), or null while it is off. */
  briefTime: string | null
}>()

/** The band starts at 4 AM, as Duet's does, so a night's quiet hours sit at its two ends. */
const START_MINUTES = 4 * 60
const HOURS = ['4 AM', '8 AM', '12 PM', '4 PM', '8 PM', '12 AM']

type Segment = [number, number]

/** Where a time of day sits along the band, from 0 to 1. */
function along(minutes: number): number {
  return ((((minutes - START_MINUTES) % 1440) + 1440) % 1440) / 1440
}

function percent(value: number): string {
  return `${(value * 100).toFixed(3)}%`
}

function span([from, to]: Segment): Record<string, string> {
  return { left: percent(from), width: percent(to - from) }
}

const quietRange = computed<Segment | null>(() => {
  const from = clockMinutes(props.quiet?.from ?? '')
  const to = clockMinutes(props.quiet?.to ?? '')
  if (!props.quiet?.enabled || from === null || to === null || from === to) return null
  return [along(from), along(to)]
})

/** The stretches that have some width: a night's quiet hours wrap round the band's ends. */
function widths(segments: Segment[]): Segment[] {
  return segments.filter(([start, end]) => end > start)
}

const quietSegments = computed<Segment[]>(() => {
  const range = quietRange.value
  if (!range) return []
  const [from, to] = range
  return widths(from < to ? [[from, to]] : [[from, 1], [0, to]])
})

const daySegments = computed<Segment[]>(() => {
  const range = quietRange.value
  if (!range) return [[0, 1]]
  const [from, to] = range
  return widths(from < to ? [[0, from], [to, 1]] : [[to, from]])
})

const edges = computed(() => quietRange.value ?? [])

const briefAt = computed(() => {
  const minutes = clockMinutes(props.briefTime ?? '')
  return minutes === null ? null : along(minutes)
})

/** Check-ins run across the longest waking stretch, inset from its ends. */
const checkIns = computed<Segment | null>(() => {
  const widest = [...daySegments.value].sort((left, right) => (right[1] - right[0]) - (left[1] - left[0]))[0]
  if (!widest || widest[1] - widest[0] < 0.12) return null
  return [widest[0] + 0.02, widest[1] - 0.02]
})

const summary = computed(() => [
  props.quiet?.enabled ? `Quiet hours from ${clockLabel(props.quiet.from)} to ${clockLabel(props.quiet.to)}.` : 'No quiet hours.',
  props.briefTime ? `Morning brief at ${clockLabel(props.briefTime)}.` : '',
  'Check-ins during the day.',
].filter(Boolean).join(' '))
</script>

<style scoped>
.day-timeline {
  --day-band-day: #f5e7cf;
  --day-band-quiet: #d5e1f2;
  --day-band-pill: rgb(20 20 19 / 0.07);
  margin: 0;
}

html[data-theme='dark'] .day-timeline {
  --day-band-day: #2d1b05;
  --day-band-quiet: #223958;
  --day-band-pill: rgb(255 255 255 / 0.1);
}

.day-band {
  position: relative;
  height: 76px;
  overflow: hidden;
  border-radius: 16px;
}

.day-band-day,
.day-band-quiet {
  position: absolute;
  top: 0;
  bottom: 0;
}

.day-band-day {
  background: var(--day-band-day);
}

.day-band-quiet {
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding-bottom: 12px;
  background: var(--day-band-quiet);
  color: var(--text-primary);
}

.day-band-moon {
  width: 18px;
  height: 18px;
  stroke-width: 1.75;
}

/* Duet's white grips where quiet hours begin and end. */
.day-band-edge {
  position: absolute;
  top: 50%;
  width: 4px;
  height: 26px;
  border-radius: 2px;
  background: var(--text-primary);
  transform: translate(-50%, -50%);
}

.day-band-brief {
  position: absolute;
  top: 9px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding-left: 10px;
  color: var(--text-primary);
  font-size: 13px;
  line-height: 18px;
  white-space: nowrap;
}

.day-band-brief.is-flipped {
  padding-right: 10px;
  padding-left: 0;
  transform: translateX(-100%);
}

.day-band-sun {
  width: 15px;
  height: 15px;
  stroke-width: 1.75;
}

.day-band-check-ins {
  position: absolute;
  bottom: 10px;
  overflow: hidden;
  padding: 3px 12px;
  border-radius: var(--radius-pill);
  background: var(--day-band-pill);
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.day-hours {
  position: relative;
  height: 24px;
  margin-top: 6px;
  color: var(--text-tertiary);
  font-size: 12px;
  line-height: 18px;
}

.day-hours span {
  position: absolute;
  white-space: nowrap;
}
</style>
