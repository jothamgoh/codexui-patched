import { computed, ref } from 'vue'
import { getAvailableModelCatalog, getCodexUiRuntimeConfig } from '../api/codexGateway'
import { modelChoices, type ModelChoice } from '../utils/modelChoices'
import { CLAUDE_DEFAULT_MODEL_ID, defaultProactiveModel, taskStartModel } from '../utils/proactiveModelChoices'
import { useProactiveSettings } from './useProactiveSettings'

/**
 * The models a task can start or move on, as the composer's picker lists and groups them, and the
 * one a new task starts on now (Settings › Proactive work). One copy for the app: the Start sheet
 * and a task's move both read it, loaded again each time one opens.
 */

const choices = ref<ModelChoice[]>([])
const defaultModelId = ref('')
const loadError = ref('')

async function loadModels(): Promise<void> {
  try {
    const [catalog, runtime] = await Promise.all([getAvailableModelCatalog(), getCodexUiRuntimeConfig()])
    choices.value = modelChoices(catalog.ids, catalog.models)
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
    /** A model as the picker names it; Claude's default, or its id, when the list doesn't have it. */
    labelOf: (modelId: string): string => choices.value.find((choice) => choice.value === modelId)?.label
      ?? (modelId === CLAUDE_DEFAULT_MODEL_ID ? 'Claude’s default model' : modelId),
    load: async (): Promise<void> => {
      await Promise.all([loadModels(), refresh()])
    },
  }
}
