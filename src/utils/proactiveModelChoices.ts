import type { ReasoningEffort } from '../types/codex'
import { MAX_BACKUP_MODELS } from '../types/proactive'
import { providerForModelId } from './chatProvider'
import type { ModelChoice, ModelChoiceSource } from './modelChoices'
import { effortLabel, shortModelLabel } from './phoneChrome'

/**
 * Settings › Proactive work's main and backup models, kept free of Vue so the tests can load this
 * file on its own. The rows come from modelChoices, grouped as the composer's model picker groups
 * them; `mainModel` '' is "Default", the model new Claude chats had before Jo picked one.
 */

/** What '' runs on when CodexUI's default for new chats isn't a Claude model, as the server decides. */
export const CLAUDE_DEFAULT_MODEL_ID = 'claude-default'

/** The model "Default" runs on now: CodexUI's default for new chats when it's a Claude one, else Claude's default. */
export function defaultProactiveModel(runtimeDefaultModel: string, models: readonly ModelChoiceSource[]): string {
  const configured = runtimeDefaultModel.trim()
  return configured && providerForModelId(configured, models) === 'anthropic' ? configured : CLAUDE_DEFAULT_MODEL_ID
}

/** Which model "Default" is now: "Now Claude Opus 5.5", or Claude's default before the list has it. */
export function defaultModelLine(defaultModelId: string, choices: readonly ModelChoice[]): string {
  const label = choices.find((choice) => choice.value === defaultModelId)?.label
  return label ? `Now Claude ${shortModelLabel(label)}` : 'Now Claude’s default model'
}

export type ModelRow = { title: string; line: string }

/**
 * A saved model as its row reads: its name, and under it who runs it ("OpenCode · DeepSeek"). One
 * the list doesn't have now, such as from a provider that was removed, reads by its id, and says so
 * once the list has loaded.
 */
export function modelRow(modelId: string, choices: readonly ModelChoice[], listLoaded: boolean): ModelRow {
  const choice = choices.find((candidate) => candidate.value === modelId)
  if (choice) return { title: choice.label, line: choice.group || choice.description }
  return { title: modelId, line: listLoaded ? 'Not in the model list now' : '' }
}

/** The main model's picker: "Default" first, saying which model it is now, then every model. */
export function mainModelOptions(choices: readonly ModelChoice[], defaultLine: string): ModelChoice[] {
  return [{ value: '', label: 'Default', description: defaultLine, group: '' }, ...choices]
}

/** Which model the main model is now, as a line: "Now DeepSeek V4 Flash", or `defaultLine` for Default. */
export function mainModelLine(mainModel: string, choices: readonly ModelChoice[], defaultLine: string): string {
  if (!mainModel) return defaultLine
  return `Now ${choices.find((choice) => choice.value === mainModel)?.label ?? mainModel}`
}

/** "Tasks start on"'s picker: "Main model" first, saying which model that is now, then every model. */
export function taskModelOptions(choices: readonly ModelChoice[], mainLine: string): ModelChoice[] {
  return [{ value: '', label: 'Main model', description: mainLine, group: '' }, ...choices]
}

/**
 * The model a new task starts on now, as the server picks it before any backup: "Tasks start on"
 * when Jo picked one, else the main model, else Default (`defaultModelId`).
 */
export function taskStartModel(settings: { mainModel: string; taskModel: string } | null, defaultModelId: string): string {
  return settings?.taskModel.trim() || settings?.mainModel.trim() || defaultModelId
}

/**
 * The models Jo can add as a backup: any but the one the main model runs on and those already
 * backups, and none once there are 5.
 */
export function backupChoices(choices: readonly ModelChoice[], mainModelId: string, backups: readonly string[]): ModelChoice[] {
  if (backups.length >= MAX_BACKUP_MODELS) return []
  const taken = new Set([mainModelId, ...backups])
  return choices.filter((choice) => !taken.has(choice.value))
}

/**
 * The save for a new main model. A backup it now runs on leaves the backups in the same save, since
 * a model can't stand in for itself.
 */
export function mainModelPatch(mainModel: string, backups: readonly string[], defaultModelId: string): { mainModel: string; backupModels?: string[] } {
  const runsOn = mainModel || defaultModelId
  const kept = backups.filter((model) => model !== runsOn)
  return kept.length === backups.length ? { mainModel } : { mainModel, backupModels: kept }
}

/** The backups with the one at `index` moved up (-1) or down (1); unchanged at either end. */
export function moveBackup(backups: readonly string[], index: number, offset: -1 | 1): string[] {
  const target = index + offset
  const next = [...backups]
  if (index < 0 || index >= next.length || target < 0 || target >= next.length) return next
  next.splice(target, 0, ...next.splice(index, 1))
  return next
}

// ── Effort ──

type EffortSource = { id: string; reasoningEfforts: readonly ReasoningEffort[] }

/** The efforts a model takes, as its agent lists them; none for one without, or one not in the list. */
export function modelEfforts(modelId: string, models: readonly EffortSource[]): readonly ReasoningEffort[] {
  return models.find((model) => model.id === modelId)?.reasoningEfforts ?? []
}

/** A model's efforts as a picker's rows. */
export function effortChoices(efforts: readonly ReasoningEffort[]): ModelChoice[] {
  return efforts.map((effort) => ({ value: effort, label: effortLabel(effort), description: '', group: '' }))
}

/** The effort a chat on this model starts at when `wanted` is asked for: '' for the model's own default, when it doesn't take it. */
export function effortOnModel(wanted: ReasoningEffort | '', modelId: string, models: readonly EffortSource[]): ReasoningEffort | '' {
  return wanted && modelEfforts(modelId, models).includes(wanted) ? wanted : ''
}

/** An effort in words: "High", or the model's default for ''. */
export function effortWords(effort: ReasoningEffort | ''): string {
  return effort ? effortLabel(effort) : 'Model’s default'
}

/** The effort a new task starts at, as the server picks it: the tasks' own, else the main model's, else CodexUI's default. */
export function taskStartEffort(settings: { mainEffort: ReasoningEffort | ''; taskEffort: ReasoningEffort | '' } | null, defaultEffort: ReasoningEffort | ''): ReasoningEffort | '' {
  return settings?.taskEffort || settings?.mainEffort || defaultEffort
}

type SavedEfforts = { taskModel: string; mainEffort: ReasoningEffort | ''; taskEffort: ReasoningEffort | '' }

/**
 * What a new main model (`mainModel`) or tasks' model (`taskModel`), '' for Default or the main one,
 * does to the saved efforts: one its model doesn't take goes back to '' in the same save. A model
 * the list doesn't have says nothing about its efforts, so they stay.
 */
export function effortPatch(
  change: { mainModel: string } | { taskModel: string },
  saved: SavedEfforts & { mainModel: string },
  defaultModelId: string,
  models: readonly EffortSource[],
): { mainEffort?: ''; taskEffort?: '' } {
  const next = { ...saved, ...change }
  const main = next.mainModel || defaultModelId
  const refuses = (modelId: string, effort: ReasoningEffort | ''): boolean =>
    Boolean(effort) && models.some((model) => model.id === modelId) && !effortOnModel(effort, modelId, models)
  return {
    ...(refuses(main, saved.mainEffort) ? { mainEffort: '' as const } : {}),
    ...(refuses(next.taskModel || main, saved.taskEffort) ? { taskEffort: '' as const } : {}),
  }
}
