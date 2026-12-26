<template>
  <div class="proactive-models" data-proactive-models>
    <section class="settings-section" aria-labelledby="proactive-main-model-title">
      <p id="proactive-main-model-title" class="settings-label">Main model</p>
      <div class="settings-group">
        <SettingsRow
          kind="link"
          :title="mainRow.title"
          :description="mainRow.line"
          :disabled="!ready || saving"
          data-proactive-main-model
          @open="mainPickerOpen = true"
        />
        <SettingsRow
          v-if="mainEfforts.length > 0"
          kind="link"
          title="Effort"
          :value="mainEffortWords"
          :disabled="!ready || saving"
          data-proactive-main-effort
          @open="mainEffortOpen = true"
        />
      </div>
      <p class="settings-caption">
        Runs your channels and tasks. A change applies only to new chats. Channel chats you already have keep their model and effort for now.
      </p>
    </section>

    <section class="settings-section" aria-labelledby="proactive-task-model-title">
      <p id="proactive-task-model-title" class="settings-label">Tasks start on</p>
      <div class="settings-group">
        <SettingsRow
          kind="link"
          :title="taskRow.title"
          :description="taskRow.line"
          :disabled="!ready || saving"
          data-proactive-task-model
          @open="taskPickerOpen = true"
        />
        <SettingsRow
          v-if="taskEfforts.length > 0"
          kind="link"
          title="Effort"
          :value="taskEffortWords"
          :disabled="!ready || saving"
          data-proactive-task-effort
          @open="taskEffortOpen = true"
        />
      </div>
      <p class="settings-caption">
        New tasks start on this. A task started by a chat that isn’t in a channel uses that chat’s model and effort instead. You can pick another model or effort as you start a task, and move a started task to another model from its menu.
      </p>
    </section>

    <section class="settings-section" aria-labelledby="proactive-backups-title">
      <p id="proactive-backups-title" class="settings-label">If it can't run</p>
      <div class="settings-group" data-proactive-backups>
        <SettingsRow v-if="backups.length === 0" title="Wait for it" />
        <SettingsRow
          v-for="(backup, index) in backupRows"
          :key="backup.id"
          :title="backup.title"
          :description="backup.line"
          data-proactive-backup
        >
          <span class="proactive-models-actions">
            <button
              v-if="backups.length > 1"
              type="button"
              class="proactive-models-action"
              :aria-label="`Move ${backup.title} up`"
              :disabled="!ready || saving || index === 0"
              @click="void saveBackups(moveBackup(backups, index, -1))"
            >
              <ArrowUp aria-hidden="true" />
            </button>
            <button
              v-if="backups.length > 1"
              type="button"
              class="proactive-models-action"
              :aria-label="`Move ${backup.title} down`"
              :disabled="!ready || saving || index === backups.length - 1"
              @click="void saveBackups(moveBackup(backups, index, 1))"
            >
              <ArrowDown aria-hidden="true" />
            </button>
            <button
              type="button"
              class="proactive-models-action"
              :aria-label="`Remove ${backup.title}`"
              :disabled="!ready || saving"
              @click="void saveBackups(backups.filter((_, at) => at !== index))"
            >
              <X aria-hidden="true" />
            </button>
          </span>
        </SettingsRow>
        <SettingsRow
          v-if="addable.length > 0"
          kind="link"
          :icon="Plus"
          title="Add a backup"
          :disabled="!ready || saving"
          data-proactive-add-backup
          @open="addPickerOpen = true"
        />
      </div>
      <p class="settings-caption">
        New work goes to the first backup that can run. If none can, it waits for the main model. You can add up to {{ MAX_BACKUP_MODELS }} backups.
      </p>
    </section>

    <p v-if="error" class="settings-error" role="alert">{{ error }}</p>

    <OptionSheet
      v-model:open="mainPickerOpen"
      title="Main model"
      :model-value="mainModel"
      :options="mainOptions"
      @update:model-value="void chooseMain($event)"
    />
    <OptionSheet
      v-model:open="taskPickerOpen"
      title="Tasks start on"
      :model-value="taskModel"
      :options="taskOptions"
      @update:model-value="void chooseTaskModel($event)"
    />
    <OptionSheet
      v-model:open="mainEffortOpen"
      title="Effort"
      :model-value="settings?.mainEffort ?? ''"
      :options="mainEffortOptions"
      @update:model-value="void chooseEffort('mainEffort', $event)"
    />
    <OptionSheet
      v-model:open="taskEffortOpen"
      title="Effort for tasks"
      :model-value="settings?.taskEffort ?? ''"
      :options="taskEffortOptions"
      @update:model-value="void chooseEffort('taskEffort', $event)"
    />
    <OptionSheet
      v-model:open="addPickerOpen"
      title="Add a backup"
      model-value=""
      :options="addable"
      @update:model-value="void saveBackups([...backups, $event])"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ArrowDown, ArrowUp, Plus, X } from '@lucide/vue'
import { getAvailableModelCatalog, getCodexUiRuntimeConfig, type AvailableModel } from '../../../api/codexGateway'
import { useProactiveSettings } from '../../../composables/useProactiveSettings'
import type { ReasoningEffort } from '../../../types/codex'
import { MAX_BACKUP_MODELS } from '../../../types/proactive'
import { modelChoices, type ModelChoice } from '../../../utils/modelChoices'
import {
  backupChoices,
  defaultModelLine,
  defaultProactiveModel,
  effortChoices,
  effortOnModel,
  effortPatch,
  effortWords,
  mainModelLine,
  mainModelOptions,
  mainModelPatch,
  modelEfforts,
  modelRow,
  moveBackup,
  taskModelOptions,
  taskStartEffort,
  taskStartModel,
  type ModelRow,
} from '../../../utils/proactiveModelChoices'
import OptionSheet from '../chrome/OptionSheet.vue'
import SettingsRow from './SettingsRow.vue'
import './settings.css'

/**
 * Settings › Proactive work › Main model, "Tasks start on", and the backups under "If it can't
 * run": the model new channel chats start on, the one new tasks' chats and repeats' fresh runs start
 * on ("Main model" until Jo picks another), and the ones that take new work, in order, when it can't
 * run (proactiveModels.ts on the server). Under each of the first two, the effort its chats start
 * at, from those its model takes. Each choice saves at once; chats that exist keep their
 * model. The models are the composer picker's, grouped the same way.
 */
const { settings, save } = useProactiveSettings()
const saving = ref(false)
const saveError = ref('')
const modelsError = ref('')
const mainPickerOpen = ref(false)
const addPickerOpen = ref(false)
const taskPickerOpen = ref(false)
const mainEffortOpen = ref(false)
const taskEffortOpen = ref(false)

const listLoaded = ref(false)
const choices = ref<ModelChoice[]>([])
const models = ref<AvailableModel[]>([])
const defaultModelId = ref('')
const defaultEffort = ref<ReasoningEffort | ''>('')

const ready = computed(() => settings.value !== null)
const mainModel = computed(() => settings.value?.mainModel ?? '')
const taskModel = computed(() => settings.value?.taskModel ?? '')
const backups = computed(() => settings.value?.backupModels ?? [])
const error = computed(() => saveError.value || modelsError.value)

const defaultLine = computed(() => defaultModelLine(defaultModelId.value, choices.value))
const mainRow = computed<ModelRow>(() => (mainModel.value ? modelRow(mainModel.value, choices.value, listLoaded.value) : { title: 'Default', line: defaultLine.value }))
const backupRows = computed(() => backups.value.map((id) => ({ id, ...modelRow(id, choices.value, listLoaded.value) })))
const mainOptions = computed(() => mainModelOptions(choices.value, defaultLine.value))
const mainLine = computed(() => mainModelLine(mainModel.value, choices.value, defaultLine.value))
const taskRow = computed<ModelRow>(() => (taskModel.value ? modelRow(taskModel.value, choices.value, listLoaded.value) : { title: 'Main model', line: mainLine.value }))
const taskOptions = computed(() => taskModelOptions(choices.value, mainLine.value))
const addable = computed(() => backupChoices(choices.value, mainModel.value || defaultModelId.value, backups.value))

/** The models the main model and tasks run on now, the efforts each takes, and the one its chats start at. */
const mainRunsOn = computed(() => mainModel.value || defaultModelId.value)
const taskRunsOn = computed(() => taskStartModel(settings.value, defaultModelId.value))
const mainEfforts = computed(() => modelEfforts(mainRunsOn.value, models.value))
const taskEfforts = computed(() => modelEfforts(taskRunsOn.value, models.value))
const wordsOn = (effort: ReasoningEffort | '', modelId: string): string => effortWords(effortOnModel(effort, modelId, models.value))
const mainEffortWords = computed(() => wordsOn(settings.value?.mainEffort || defaultEffort.value, mainRunsOn.value))
const taskEffortWords = computed(() => wordsOn(taskStartEffort(settings.value, defaultEffort.value), taskRunsOn.value))
const mainEffortOptions = computed(() => [
  { value: '', label: 'Default', description: `Now ${wordsOn(defaultEffort.value, mainRunsOn.value)}`, group: '' },
  ...effortChoices(mainEfforts.value),
])
const taskEffortOptions = computed(() => [
  { value: '', label: 'Same as the main model', description: `Now ${wordsOn(settings.value?.mainEffort || defaultEffort.value, taskRunsOn.value)}`, group: '' },
  ...effortChoices(taskEfforts.value),
])

async function loadModels(): Promise<void> {
  try {
    const [catalog, runtime] = await Promise.all([getAvailableModelCatalog(), getCodexUiRuntimeConfig()])
    models.value = catalog.models
    choices.value = modelChoices(catalog.ids, catalog.models)
    defaultModelId.value = defaultProactiveModel(runtime.defaultModel, catalog.models)
    defaultEffort.value = runtime.defaultReasoningEffort
    modelsError.value = ''
  } catch {
    modelsError.value = 'Couldn’t load the models. Close Settings and open it again.'
  } finally {
    listLoaded.value = true
  }
}

async function saveChange(patch: Parameters<typeof save>[0], fallback: string): Promise<void> {
  saving.value = true
  saveError.value = ''
  try {
    await save(patch)
  } catch (caught) {
    saveError.value = caught instanceof Error && caught.message ? caught.message : fallback
  } finally {
    saving.value = false
  }
}

/** The saved efforts a new model doesn't take, cleared in the same save. */
function effortsAfter(change: Parameters<typeof effortPatch>[0]): ReturnType<typeof effortPatch> {
  return settings.value ? effortPatch(change, settings.value, defaultModelId.value, models.value) : {}
}

function chooseEffort(field: 'mainEffort' | 'taskEffort', effort: string): Promise<void> {
  return saveChange({ [field]: effort as ReasoningEffort | '' }, 'Couldn’t save the effort. Try again.')
}

function chooseMain(model: string): Promise<void> {
  return saveChange({ ...mainModelPatch(model, backups.value, defaultModelId.value), ...effortsAfter({ mainModel: model }) }, 'Couldn’t save the main model. Try again.')
}

function chooseTaskModel(model: string): Promise<void> {
  return saveChange({ taskModel: model, ...effortsAfter({ taskModel: model }) }, 'Couldn’t save the model tasks start on. Try again.')
}

function saveBackups(next: string[]): Promise<void> {
  return saveChange({ backupModels: next }, 'Couldn’t save your backups. Try again.')
}

onMounted(() => { void loadModels() })
</script>

<style scoped>
.proactive-models {
  display: flex;
  flex-direction: column;
  gap: 22px;
}

.proactive-models-actions {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 2px;
  margin-right: -8px;
}

.proactive-models-action {
  display: inline-flex;
  width: 40px;
  height: 40px;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-pill);
  color: var(--text-secondary);
  -webkit-tap-highlight-color: transparent;
}

.proactive-models-action :deep(svg) {
  width: 20px;
  height: 20px;
}

.proactive-models-action:active:not(:disabled) {
  background: var(--surface-hover);
}

.proactive-models-action:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.proactive-models-action:disabled {
  cursor: not-allowed;
  opacity: 0.3;
}

@media (hover: hover) {
  .proactive-models-action:hover:not(:disabled) {
    background: var(--surface-hover);
  }
}
</style>
