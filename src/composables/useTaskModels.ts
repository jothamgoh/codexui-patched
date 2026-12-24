import { computed, ref } from 'vue'
import { getAvailableModelCatalog, getCodexUiRuntimeConfig, type AvailableModel } from '../api/codexGateway'
import type { ReasoningEffort } from '../types/codex'
import { modelChoices, type ModelChoice } from '../utils/modelChoices'
import { CLAUDE_DEFAULT_MODEL_ID, defaultProactiveModel, effortChoices, effortOnModel, modelEfforts, taskStartEffort, taskStartModel } from '../utils/proactiveModelChoices'
import { useProactiveSettings } from './useProactiveSettings'

/**
 * The models a task can start or move on, as the composer's picker lists and groups them, and the
 * one a new task starts on now, with its effort (Settings › Proactive work). One copy for the app: the Start sheet
 * and a task's move both read it, loaded again each time one opens.
 */

const choices = ref<ModelChoice[]>([])
const models = ref<AvailableModel[]>([])
const defaultModelId = ref('')
const defaultEffort = ref<ReasoningEffort | ''>('')
const loadError = ref('')

async function loadModels(): Promise<void> {
  try {
    const [catalog, runtime] = await Promise.all([getAvailableModelCatalog(), getCodexUiRuntimeConfig()])
    choices.value = modelChoices(catalog.ids, catalog.models)
    models.value = catalog.models
    defaultEffort.value = runtime.defaultReasoningEffort
    defaultModelId.value = defaultProactiveModel(runtime.defaultModel, catalog.models)
    loadError.value = ''
  } catch {
    loadError.value = 'Couldn’t load the models. Close this and try again.'
  }
}

export function useTaskModels() {
  const { settings, refresh } = useProactiveSettings()
  return {
    choices,
    loadError,
    /** The model a new task starts on now, before any backup. */
    taskDefault: computed(() => taskStartModel(settings.value, defaultModelId.value)),
    /** The efforts a model takes, as a picker's rows; none when it has no effort to pick. */
    effortsOf: (modelId: string): ModelChoice[] => effortChoices(modelEfforts(modelId, models.value)),
    /** The effort a new task on this model starts at: `picked`, else the one tasks start at; '' for the model's own default. */
    startEffort: (modelId: string, picked: ReasoningEffort | ''): ReasoningEffort | '' =>
      effortOnModel(picked || taskStartEffort(settings.value, defaultEffort.value), modelId, models.value),
    /** A model as the picker names it; Claude's default, or its id, when the list doesn't have it. */
    labelOf: (modelId: string): string => choices.value.find((choice) => choice.value === modelId)?.label
      ?? (modelId === CLAUDE_DEFAULT_MODEL_ID ? 'Claude’s default model' : modelId),
    load: async (): Promise<void> => {
      await Promise.all([loadModels(), refresh()])
    },
  }
}
