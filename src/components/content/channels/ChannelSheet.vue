<template>
  <BottomSheet :open="open" :title="editing ? 'Edit channel' : 'New channel'" max-height="92dvh" @update:open="!$event && emit('close')">
    <form class="channel-form" @submit.prevent="save">
      <div class="channel-form-icon">
        <ChannelIcon :icon="icon" :color="color" size="large" tile />
        <button type="button" class="channel-form-change" :aria-expanded="pickerOpen" @click="pickerOpen = !pickerOpen">
          {{ pickerOpen ? 'Done' : 'Change icon' }}
        </button>
      </div>
      <div v-if="pickerOpen" class="channel-form-picker">
        <div class="channel-form-icons" role="radiogroup" aria-label="Icon">
          <button
            v-for="choice in CHANNEL_ICONS"
            :key="choice"
            type="button"
            role="radio"
            class="channel-form-choice"
            :class="{ 'is-chosen': choice === icon }"
            :aria-checked="choice === icon"
            :aria-label="ICON_NAMES[choice]"
            @click="icon = choice"
          >
            <ChannelIcon :icon="choice" :color="color" />
          </button>
        </div>
        <div class="channel-form-colors" role="radiogroup" aria-label="Colour">
          <button
            v-for="choice in CHANNEL_COLORS"
            :key="choice"
            type="button"
            role="radio"
            class="channel-form-swatch"
            :class="[`is-${choice}`, { 'is-chosen': choice === color }]"
            :aria-checked="choice === color"
            :aria-label="choice"
            @click="color = choice"
          >
            <span aria-hidden="true" />
          </button>
        </div>
      </div>
      <p v-if="parent" class="channel-form-parent">
        <ChannelIcon :icon="parent.icon" :color="parent.color" size="small" />
        <span>Under {{ parent.name }}, your main channel</span>
      </p>
      <ChannelMadeEntry v-if="editing && channel" :channel="channel" @leave="emit('close')" />

      <label class="channel-form-field">
        <span class="channel-form-label">Name</span>
        <DictationField
          ref="nameField"
          v-model="name"
          label="Name"
          maxlength="40"
          autocomplete="off"
          enterkeyhint="next"
          placeholder="Q4 planning"
          :disabled="busy"
          @busy-change="nameDictating = $event"
        />
      </label>
      <label class="channel-form-field is-purpose">
        <span class="channel-form-label">Purpose</span>
        <DictationField
          v-model="purpose"
          multiline
          label="Purpose"
          rows="3"
          maxlength="2000"
          placeholder="What should Claude know about this channel?"
          :disabled="busy"
          @busy-change="purposeDictating = $event"
        />
      </label>
      <div class="channel-form-field">
        <span class="channel-form-label">Folder</span>
        <FolderField
          v-model="cwd"
          :folders="folders"
          :home-directory="homeDirectory"
          :disabled="busy"
          sheet-title="Where the channel works"
          aria-label="Choose the channel's folder"
        />
      </div>

      <p v-if="error" class="channel-form-error" role="alert">{{ error }}</p>
      <div class="channel-form-actions">
        <button type="button" class="channel-form-button" :disabled="busy" @click="emit('close')">Cancel</button>
        <button type="submit" class="channel-form-button is-primary" :disabled="!canSave">
          {{ busy ? 'Saving…' : editing ? 'Save' : 'Create' }}
        </button>
      </div>
      <MorningBriefSettings v-if="editing && channel?.id === EVERYTHING_CHANNEL_ID" class="channel-form-brief" />
      <ChannelCheckInControl v-else-if="editing && channel" :channel-id="channel.id" />
      <ChannelCoverControl v-if="editing && channel" :channel-id="channel.id" />
      <button
        v-if="editing && channel && channel.id !== EVERYTHING_CHANNEL_ID"
        type="button"
        class="channel-form-delete"
        :class="{ 'is-confirming': confirmingDelete }"
        :disabled="busy"
        @click="remove"
        @blur="confirmingDelete = false"
      >
        <Trash2 aria-hidden="true" />
        {{ confirmingDelete ? 'Tap again to delete' : 'Delete channel' }}
      </button>
      <p v-if="editing && channel && channel.id !== EVERYTHING_CHANNEL_ID" class="channel-form-hint">Its chat and tasks stay: the tasks move to Everything.</p>
    </form>
  </BottomSheet>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Trash2 } from '@lucide/vue'
import BottomSheet from '@/components/ui/sheet/BottomSheet.vue'
import { useChannels } from '../../../composables/useChannels'
import { useMobile } from '../../../composables/useMobile'
import { CHANNEL_COLORS, CHANNEL_ICONS, EVERYTHING_CHANNEL_ID, type Channel, type ChannelColor, type ChannelIcon as ChannelIconName } from '../../../types/channels'
import { isRootChannel } from '../../../utils/channelTree'
import DictationField from '../DictationField.vue'
import FolderField from '../chrome/FolderField.vue'
import MorningBriefSettings from '../settings/MorningBriefSettings.vue'
import ChannelCheckInControl from './ChannelCheckInControl.vue'
import ChannelCoverControl from './ChannelCoverControl.vue'
import ChannelIcon from './ChannelIcon.vue'
import ChannelMadeEntry from './ChannelMadeEntry.vue'

type FolderOption = { value: string; label: string }

/**
 * New channel, as Duet's: an icon in the channel's colour ("Change icon" opens the icons and
 * colours), a name, a purpose Claude reads ("What should Claude know about this channel?"), and the
 * folder its chat and tasks work in, picked as Start task picks one, Everything's until Jo picks
 * another. It sits under Everything, as every channel but Everything does, and says so. The same sheet edits a
 * channel, sets its check-in (ChannelCheckInControl, saved as it changes; Everything's is the
 * morning brief, as Settings sets it) and whether a backup may cover it (ChannelCoverControl, also
 * saved as it changes), and deletes one with a second tap.
 */
const props = defineProps<{
  open: boolean
  /** The channel to edit; null makes a new one. */
  channel: Channel | null
  folders: FolderOption[]
  /** A new channel's folder until Jo picks another: Everything's, the channel it goes under. */
  defaultCwd: string
  homeDirectory: string
}>()

const emit = defineEmits<{
  (event: 'close'): void
  (event: 'saved', channel: Channel): void
  (event: 'deleted', channelId: string): void
}>()

const ICON_NAMES: Record<ChannelIconName, string> = {
  layers: 'Layers', briefcase: 'Briefcase', code: 'Code', plane: 'Plane', home: 'Home', heart: 'Heart',
  book: 'Book', chart: 'Chart', sparkles: 'Sparkles', leaf: 'Leaf', calendar: 'Calendar', wallet: 'Wallet',
}

const { channels, create, update, remove: removeChannel } = useChannels()
const { isMobile } = useMobile()
const icon = ref<ChannelIconName>('sparkles')
const color = ref<ChannelColor>('pink')
const name = ref('')
const purpose = ref('')
const cwd = ref('')
const busy = ref(false)
const error = ref('')
const pickerOpen = ref(false)
const confirmingDelete = ref(false)
const nameField = ref<InstanceType<typeof DictationField> | null>(null)
/** A mic is recording or transcribing; saving now would leave its words behind. */
const nameDictating = ref(false)
const purposeDictating = ref(false)

const editing = computed(() => props.channel !== null)
/** Everything, which a new channel and every channel but Everything sits under; null for Everything itself. */
const parent = computed(() => (props.channel && isRootChannel(props.channel) ? null : channels.value.find(isRootChannel) ?? null))
const canSave = computed(() => !busy.value && !nameDictating.value && !purposeDictating.value && name.value.trim() !== '')

/** A new channel gets the next icon and colour along, so two in a row do not look the same. */
function freshLook(): { icon: ChannelIconName; color: ChannelColor } {
  const count = channels.value.length
  return { icon: CHANNEL_ICONS[(count + 7) % CHANNEL_ICONS.length]!, color: CHANNEL_COLORS[(count + 1) % CHANNEL_COLORS.length]! }
}

watch(() => [props.open, props.channel?.id] as const, async ([open]) => {
  if (!open) return
  const channel = props.channel
  const look = channel ? { icon: channel.icon, color: channel.color } : freshLook()
  icon.value = look.icon
  color.value = look.color
  name.value = channel?.name ?? ''
  purpose.value = channel?.purpose ?? ''
  cwd.value = channel?.cwd || props.defaultCwd
  error.value = ''
  busy.value = false
  pickerOpen.value = false
  confirmingDelete.value = false
  // A wide screen types straight away; a phone would cover the sheet with its keyboard.
  if (!channel && !isMobile.value) {
    await nextTick()
    nameField.value?.focus()
  }
}, { immediate: true })

async function save(): Promise<void> {
  if (!canSave.value) return
  busy.value = true
  error.value = ''
  // Without a folder, a channel works in Everything's.
  const folder = cwd.value.trim()
  const draft = { name: name.value.trim(), icon: icon.value, color: color.value, purpose: purpose.value.trim(), ...(folder ? { cwd: folder } : {}) }
  try {
    const channel = props.channel
    if (channel) {
      await update(channel.id, draft)
      emit('saved', { ...channel, ...draft })
    } else {
      emit('saved', await create({ cwd: '', ...draft }))
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Couldn’t save the channel.'
  } finally {
    busy.value = false
  }
}

async function remove(): Promise<void> {
  const channel = props.channel
  if (!channel) return
  if (!confirmingDelete.value) {
    confirmingDelete.value = true
    return
  }
  busy.value = true
  error.value = ''
  try {
    await removeChannel(channel.id)
    emit('deleted', channel.id)
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Couldn’t delete the channel.'
  } finally {
    busy.value = false
    confirmingDelete.value = false
  }
}
</script>

<style scoped>
.channel-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.channel-form-icon {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding-top: 4px;
}

.channel-form-parent {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  margin: -4px 0 0;
  color: var(--text-tertiary);
  font-size: 13px;
  line-height: 18px;
}

.channel-form-change {
  min-height: 44px;
  padding: 0 18px;
  border-radius: var(--radius-pill);
  box-shadow: inset 0 0 0 1px var(--border-strong);
  color: var(--text-primary);
  font-size: 15px;
  font-weight: 600;
}

.channel-form-picker {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px;
  border-radius: var(--radius-card);
  background: var(--surface-card);
}

.channel-form-icons {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 4px;
}

.channel-form-choice {
  display: inline-flex;
  min-height: 48px;
  align-items: center;
  justify-content: center;
  border-radius: 14px;
}

.channel-form-choice.is-chosen {
  background: var(--surface-active);
  box-shadow: inset 0 0 0 1.5px var(--text-tertiary);
}

.channel-form-colors {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 4px;
}

.channel-form-swatch {
  display: inline-flex;
  width: 44px;
  height: 44px;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
}

.channel-form-swatch span {
  width: 24px;
  height: 24px;
  border-radius: var(--radius-pill);
  background: var(--swatch);
}

.channel-form-swatch.is-chosen span {
  box-shadow: 0 0 0 2px var(--surface-card), 0 0 0 4px var(--swatch);
}

.channel-form-swatch.is-orange { --swatch: #d97757; }
.channel-form-swatch.is-pink { --swatch: #e2729f; }
.channel-form-swatch.is-blue { --swatch: #5b93e6; }
.channel-form-swatch.is-green { --swatch: #4fb04a; }
.channel-form-swatch.is-amber { --swatch: #d99a2b; }
.channel-form-swatch.is-purple { --swatch: #9b7ddd; }
.channel-form-swatch.is-grey { --swatch: #9a978f; }

.channel-form-field {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.channel-form-label {
  color: var(--text-secondary);
  font-size: 15px;
  font-weight: 500;
}

/* Each field has CodexUI's mic at its right, as the composer does. */
.channel-form-field :deep([data-dictation-target]) {
  width: 100%;
  height: auto;
  min-height: 52px;
  padding: 12px 52px 12px 16px;
  border: 0;
  border-radius: 16px;
  background: var(--surface-card);
  box-shadow: inset 0 0 0 1.5px var(--border-strong);
  color: var(--text-primary);
  font-size: 16px;
  line-height: 1.4;
  outline: none;
}

.channel-form-field :deep([data-dictation-target]:focus),
.channel-form-field :deep([data-dictation-target]:focus-visible) {
  box-shadow: inset 0 0 0 2px var(--status-working);
}

.channel-form-field :deep([data-dictation-target]::placeholder) {
  color: var(--text-tertiary);
}

.channel-form-field.is-purpose :deep([data-dictation-target]) {
  min-height: 96px;
  resize: none;
}

.channel-form-field :deep(.dictation-field-mic) {
  top: 4px;
  right: 4px;
  width: 44px;
  height: 44px;
  border-radius: var(--radius-pill);
  color: var(--text-secondary);
}

.channel-form-field :deep(.dictation-field-mic svg) {
  width: 21px;
  height: 21px;
}

.channel-form-error {
  margin: 0;
  color: var(--status-danger);
  font-size: 14px;
  line-height: 20px;
}

.channel-form-actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.channel-form-button {
  min-height: 50px;
  border-radius: var(--radius-pill);
  box-shadow: inset 0 0 0 1px var(--border-strong);
  color: var(--text-primary);
  font-size: 16px;
  font-weight: 600;
}

.channel-form-button.is-primary {
  background: var(--surface-inverse);
  box-shadow: none;
  color: var(--content-bg);
}

.channel-form-button:disabled {
  opacity: 0.5;
}

.channel-form-delete {
  display: inline-flex;
  min-height: 44px;
  align-self: center;
  align-items: center;
  gap: 8px;
  padding: 0 16px;
  border-radius: var(--radius-pill);
  color: var(--status-danger);
  font-size: 15px;
  font-weight: 600;
}

.channel-form-delete svg {
  width: 18px;
  height: 18px;
}

.channel-form-delete.is-confirming {
  background: color-mix(in srgb, var(--status-danger) 14%, transparent);
}

.channel-form-hint {
  margin: -10px 0 0;
  color: var(--text-tertiary);
  font-size: 13px;
  text-align: center;
}

.channel-form-change:focus-visible,
.channel-form-choice:focus-visible,
.channel-form-swatch:focus-visible,
.channel-form-button:focus-visible,
.channel-form-delete:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
</style>
