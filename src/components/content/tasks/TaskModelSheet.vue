<template>
  <OptionSheet
    :open="todo !== null"
    title="Move to another model"
    :model-value="current"
    :options="choices"
    :disabled="busy"
    stay-open
    @update:open="!$event && !busy && emit('close')"
    @update:model-value="void move($event)"
  >
    <template #before>
      <div ref="topRef" class="task-model-top">
        <p class="task-model-intro">A new chat on the model you pick carries on with what was said so far. This chat stays on the task as its earlier chat.<template v-if="current"> It's on {{ labelOf(current) }} now.</template></p>
        <p v-if="busy" class="task-model-status" role="status">Moving to {{ labelOf(target) }}…</p>
        <p v-if="error" class="task-model-error" role="alert">{{ error }}</p>
        <button v-if="backup && !busy" type="button" class="task-model-backup" data-task-model-backup @click="void move(backup)">
          Move to {{ labelOf(backup) }}
        </button>
      </div>
    </template>
  </OptionSheet>
</template>

<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { TaskModelError, type TodoItem } from '../../../api/chatTasks'
import { resumeThread } from '../../../api/codexGateway'
import { useTaskModels } from '../../../composables/useTaskModels'
import { useTodos } from '../../../composables/useTodos'
import OptionSheet from '../chrome/OptionSheet.vue'

/**
 * Move to another model, from a started task's ⋯: every model, grouped as the composer's picker
 * groups them. Picking one moves the task to a new chat on it, handed the conversation so far
 * (taskMoves.ts on the server); the sheet stays while it moves, and closes once it has. When it
 * can't (mid-reply, a question waiting, a model that can't run now), it says why, and offers Jo's
 * first backup that can run for him to pick himself.
 */
const props = defineProps<{ todo: TodoItem | null }>()
const emit = defineEmits<{ close: [] }>()

const { choices, labelOf, load, loadError } = useTaskModels()
const { moveTask } = useTodos()
const busy = ref(false)
const target = ref('')
const error = ref('')
const backup = ref<string | null>(null)
/** The model the task's chat is on now: ticked in the list, and picking it again does nothing. */
const current = ref('')

watch(() => props.todo?.id, (id) => {
  error.value = ''
  backup.value = null
  current.value = ''
  if (!id) return
  void load()
  const threadId = props.todo?.threadId
  if (threadId) {
    void resumeThread(threadId)
      .then((config) => { if (props.todo?.threadId === threadId) current.value = config.model })
      .catch(() => { /* The list still works; only the tick is missing. */ })
  }
}, { immediate: true })

watch(loadError, (problem) => { if (problem && props.todo) error.value = problem })

/** Above the rows: a model picked low in the list still shows how its move goes. */
const topRef = ref<HTMLElement | null>(null)
watch([busy, error], ([moving, problem]) => {
  if (moving || problem) void nextTick(() => topRef.value?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }))
})

async function move(model: string): Promise<void> {
  const todo = props.todo
  if (!todo || busy.value || !model) return
  busy.value = true
  target.value = model
  error.value = ''
  backup.value = null
  try {
    await moveTask(todo.id, model)
    emit('close')
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Couldn’t move the task.'
    backup.value = cause instanceof TaskModelError ? cause.unavailable?.backup ?? null : null
  } finally {
    busy.value = false
  }
}
</script>

<style scoped>
.task-model-top {
  margin-bottom: 14px;
  scroll-margin-top: 80px;
}

.task-model-intro {
  margin: 0;
  padding: 0 4px;
  color: var(--text-secondary);
  font-size: 15px;
  line-height: 21px;
}

.task-model-status,
.task-model-error {
  margin: 10px 0 0;
  padding: 0 4px;
  font-size: 14px;
  line-height: 20px;
}

.task-model-status {
  color: var(--text-secondary);
}

.task-model-error {
  color: var(--status-danger);
}

.task-model-backup {
  min-height: 40px;
  margin-top: 4px;
  padding: 0 4px;
  color: var(--text-primary);
  font-size: 15px;
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 3px;
}
</style>
