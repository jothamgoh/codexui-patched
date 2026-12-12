<template>
  <span class="channel-icon" :class="[`is-${color}`, `is-${size}`, { 'has-tile': tile }]" aria-hidden="true">
    <component :is="ICONS[icon] ?? Layers" class="channel-icon-glyph" />
  </span>
</template>

<script setup lang="ts">
import type { Component } from 'vue'
import { BookOpen, Briefcase, CalendarDays, ChartLine, CodeXml, Heart, House, Layers, Leaf, Plane, Sparkles, Wallet } from '@lucide/vue'
import type { ChannelColor, ChannelIcon } from '../../../types/channels'

/** A channel's icon as Duet draws it: a line icon in the channel's colour, on a soft tile in lists. */
withDefaults(defineProps<{
  icon: ChannelIcon
  color: ChannelColor
  size?: 'small' | 'medium' | 'large'
  tile?: boolean
}>(), { size: 'medium', tile: false })

const ICONS: Record<ChannelIcon, Component> = {
  layers: Layers,
  briefcase: Briefcase,
  code: CodeXml,
  plane: Plane,
  home: House,
  heart: Heart,
  book: BookOpen,
  chart: ChartLine,
  sparkles: Sparkles,
  leaf: Leaf,
  calendar: CalendarDays,
  wallet: Wallet,
}
</script>

<style scoped>
.channel-icon {
  --channel-ink: #c96442;
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  color: var(--channel-ink);
}

/* Duet's palette: warm on cream in light mode, a touch brighter on near-black. */
.channel-icon.is-orange { --channel-ink: #c96442; }
.channel-icon.is-pink { --channel-ink: #c4527f; }
.channel-icon.is-blue { --channel-ink: #2f6fd0; }
.channel-icon.is-green { --channel-ink: #2f8a3a; }
.channel-icon.is-amber { --channel-ink: #b07408; }
.channel-icon.is-purple { --channel-ink: #7a5cc4; }
.channel-icon.is-grey { --channel-ink: #6b6963; }

:global(html[data-theme='dark']) .channel-icon.is-orange { --channel-ink: #d97757; }
:global(html[data-theme='dark']) .channel-icon.is-pink { --channel-ink: #e2729f; }
:global(html[data-theme='dark']) .channel-icon.is-blue { --channel-ink: #6da7ec; }
:global(html[data-theme='dark']) .channel-icon.is-green { --channel-ink: #55bf50; }
:global(html[data-theme='dark']) .channel-icon.is-amber { --channel-ink: #e0a03a; }
:global(html[data-theme='dark']) .channel-icon.is-purple { --channel-ink: #a98be8; }
:global(html[data-theme='dark']) .channel-icon.is-grey { --channel-ink: #a3a199; }

.channel-icon.is-small { width: 18px; height: 18px; }
.channel-icon.is-medium { width: 22px; height: 22px; }
.channel-icon.is-large { width: 56px; height: 56px; }

.channel-icon-glyph {
  width: 100%;
  height: 100%;
  stroke-width: 1.75;
}

.channel-icon.is-large .channel-icon-glyph {
  stroke-width: 1.5;
}

.channel-icon.has-tile {
  border-radius: 10px;
  background: color-mix(in srgb, var(--channel-ink) 14%, transparent);
}

.channel-icon.has-tile.is-small { width: 28px; height: 28px; padding: 5px; }
.channel-icon.has-tile.is-medium { width: 36px; height: 36px; padding: 7px; border-radius: 12px; }
.channel-icon.has-tile.is-large { width: 72px; height: 72px; padding: 14px; border-radius: 22px; }
</style>
