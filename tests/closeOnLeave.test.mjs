import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

// The composable, Vue and vue-router from one bundle, so they share one copy of Vue.
async function loadKit() {
  const { outputFiles } = await build({
    stdin: {
      contents: [
        "export { useCloseOnLeave } from './src/composables/useCloseOnLeave.ts'",
        "export { coldTaskLanding } from './src/utils/appRoutes.ts'",
        "export { createRenderer, defineComponent, h, nextTick, ref, watch } from 'vue'",
        "export { createMemoryHistory, createRouter, START_LOCATION } from 'vue-router'",
      ].join('\n'),
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      sourcefile: 'close-on-leave-kit.ts',
      loader: 'ts',
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

const { useCloseOnLeave, coldTaskLanding, createRenderer, defineComponent, h, nextTick, ref, watch, createMemoryHistory, createRouter, START_LOCATION } = await loadKit()

/** Vue drawing into plain objects: real components, updated in the order the app updates them. */
const renderer = createRenderer({
  createElement: (tag) => ({ tag, children: [], parent: null }),
  createText: (text) => ({ text, parent: null }),
  createComment: (text) => ({ comment: text, parent: null }),
  setText: (node, text) => { node.text = text },
  setElementText: (node, text) => { node.children = [{ text, parent: node }] },
  insert: (child, parent, anchor) => {
    if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1)
    const at = anchor ? parent.children.indexOf(anchor) : -1
    parent.children.splice(at < 0 ? parent.children.length : at, 0, child)
    child.parent = parent
  },
  remove: (child) => {
    if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1)
    child.parent = null
  },
  parentNode: (node) => node.parent,
  nextSibling: (node) => (node.parent ? node.parent.children[node.parent.children.indexOf(node) + 1] ?? null : null),
  patchProp: () => {},
})

/** A sheet as BottomSheet is one: the host passes `open`; leaving asks it to close with update:open. */
const Sheet = defineComponent({
  props: { open: Boolean },
  emits: ['update:open'],
  setup(props, { emit }) {
    useCloseOnLeave(() => props.open, () => emit('update:open', false))
    return () => h('sheet', props.open ? 'open' : 'closed')
  },
})

/** The app's screens, by the paths src/router/index.ts gives them. */
function testRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [['channel', '/channel/:channelId'], ['tasks', '/tasks'], ['task', '/task/:todoId'], ['thread', '/thread/:threadId']]
      .map(([name, path]) => ({ name, path, component: { render: () => null } })),
  })
}

/**
 * A small app in the shape of App.vue: the screen the route names, then hosts that keep a sheet's
 * state for the whole page (as useTaskPage and useInboxCards do) and draw it after the screen.
 */
function startApp({ coldLanding = false } = {}) {
  const router = testRouter()
  // As src/router/index.ts does on a phone.
  if (coldLanding) router.beforeEach((to, from) => (from === START_LOCATION ? coldTaskLanding(to) ?? true : true))
  const card = ref('')
  const task = ref('')
  const details = ref('')
  const closes = { card: 0, task: 0 }

  // Tasks opens the card a `?card=` link names, then clears the address, as TasksScreen does.
  const TasksScreen = defineComponent({
    setup() {
      watch(() => router.currentRoute.value.query.card, (id) => {
        if (typeof id !== 'string') return
        card.value = id
        void router.replace({ query: {} })
      }, { immediate: true })
      return () => h('tasks')
    },
  })
  // A chat draws its details sheet only while it is the chat on show, as ThreadConversation does.
  const ChatScreen = defineComponent({
    setup() {
      const chatId = () => String(router.currentRoute.value.params.threadId ?? '')
      return () => h('chat', [details.value && details.value === chatId()
        ? h(Sheet, { open: true, 'onUpdate:open': (open) => { if (!open) details.value = '' } })
        : null])
    },
  })
  const CardHost = defineComponent(() => () => h(Sheet, {
    open: card.value !== '',
    'onUpdate:open': (open) => { if (!open) { closes.card += 1; card.value = '' } },
  }))
  // `?todo=<id>` opens the task wherever the app is, once the address is cleared, as TaskPageHost does.
  const TaskHost = defineComponent(() => {
    watch(() => router.currentRoute.value.query.todo, (id) => {
      if (typeof id !== 'string') return
      const query = { ...router.currentRoute.value.query }
      delete query.todo
      void router.replace({ query }).then(() => { task.value = id })
    }, { immediate: true })
    return () => h(Sheet, {
      open: task.value !== '',
      'onUpdate:open': (open) => { if (!open) { closes.task += 1; task.value = '' } },
    })
  })
  const Root = defineComponent(() => () => h('app', [
    router.currentRoute.value.path === '/tasks' ? h(TasksScreen) : router.currentRoute.value.path.startsWith('/thread/') ? h(ChatScreen) : h('screen'),
    h(CardHost),
    h(TaskHost),
  ]))
  const app = renderer.createApp(Root)
  app.use(router)
  app.mount({ tag: 'root', children: [], parent: null })
  return { router, card, task, details, closes, unmount: () => app.unmount() }
}

/** Waits for the router and Vue to settle after a navigation. */
async function settle() {
  for (let round = 0; round < 5; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await nextTick()
  }
}

test('a sheet closes once the app leaves the screen it opened on, and stays while only the query changes', async () => {
  const app = startApp()
  await app.router.push('/channel/everything')
  app.card.value = 'ibx-a'
  await settle()
  await app.router.replace({ query: { voice: 'abc' } })
  await app.router.replace({ query: {} })
  await settle()
  assert.equal(app.card.value, 'ibx-a', 'the same screen, another query: still open')

  await app.router.push('/thread/claude-b')
  await settle()
  assert.equal(app.card.value, '', 'a push opening a chat closes it')
  app.unmount()
})

test('a card a link opens on Tasks stays open there, even when another card was open on the screen before', async () => {
  const app = startApp()
  await app.router.push('/channel/everything')
  app.card.value = 'ibx-a'
  await settle()

  await app.router.push('/tasks?card=ibx-b')
  await settle()
  assert.equal(app.router.currentRoute.value.fullPath, '/tasks', 'Tasks read the card from the address and cleared it')
  assert.equal(app.card.value, 'ibx-b', 'the card the link named is open over Tasks')

  await app.router.push('/channel/everything')
  await settle()
  assert.equal(app.card.value, '', 'it belongs to Tasks: going back to the chat the first card was on closes it')
  app.unmount()
})

test('a phone sent cold to a task lands on Tasks with the task open over it, and leaving Tasks closes it', async () => {
  const app = startApp({ coldLanding: true })
  await app.router.push('/task/td-rental')
  await settle()
  assert.equal(app.router.currentRoute.value.fullPath, '/tasks', 'landed on Tasks, the task read from the address')
  assert.equal(app.task.value, 'td-rental', 'the task opened for the landing stays open')
  assert.equal(app.closes.task, 0)

  await app.router.push('/thread/claude-b')
  await settle()
  assert.equal(app.task.value, '')
  app.unmount()
})

test('?todo= opens a task over the screen on show and stays as the address is cleared', async () => {
  const app = startApp()
  await app.router.push('/channel/everything')
  await app.router.push('/channel/everything?todo=td-passes')
  await settle()
  assert.equal(app.router.currentRoute.value.fullPath, '/channel/everything')
  assert.equal(app.task.value, 'td-passes')

  // A push for another task, sent while this one is open on another screen.
  await app.router.push('/tasks')
  await settle()
  assert.equal(app.task.value, '', 'leaving the chat closed it')
  await app.router.push('/channel/everything?todo=td-domain')
  await settle()
  assert.equal(app.task.value, 'td-domain', 'the task the push named opens over the chat it lands on')
  app.unmount()
})

test('a sheet whose screen goes away with it is closed, so it does not come back with the chat', async () => {
  const app = startApp()
  await app.router.push('/thread/claude-a')
  app.details.value = 'claude-a'
  await settle()

  await app.router.push('/tasks')
  await settle()
  assert.equal(app.details.value, '', 'the chat left with its details sheet, and the sheet heard it')
  await app.router.push('/thread/claude-a')
  await settle()
  assert.equal(app.details.value, '', 'back on the chat, its details stay closed')
  app.unmount()
})

test('a sheet that closes before its own navigation is not closed again', async () => {
  const app = startApp()
  await app.router.push('/tasks')
  app.card.value = 'ibx-a'
  await settle()

  // As "Open chat" on a card does: close, then go to the chat.
  app.card.value = ''
  await app.router.push('/thread/claude-b')
  await settle()
  assert.equal(app.closes.card, 0, 'the closed sheet no longer listens')

  app.unmount()
})

test('a sheet taken away while open no longer listens', async () => {
  const router = testRouter()
  const shown = ref(true)
  let closes = 0
  // Closes through its host directly, as the task page and the phone's drawer do.
  const Drawer = defineComponent(() => {
    useCloseOnLeave(() => true, () => { closes += 1 })
    return () => h('drawer')
  })
  const app = renderer.createApp(defineComponent(() => () => (shown.value ? h(Drawer) : null)))
  app.use(router)
  await router.push('/tasks')
  app.mount({ tag: 'root', children: [], parent: null })
  shown.value = false
  await settle()
  await router.push('/thread/claude-b')
  await settle()
  assert.equal(closes, 0)
  app.unmount()
})

test('without the app router the sheet works as before', async () => {
  const open = ref(true)
  const app = renderer.createApp(defineComponent(() => () => h(Sheet, { open: open.value, 'onUpdate:open': (value) => { open.value = value } })))
  assert.doesNotThrow(() => app.mount({ tag: 'root', children: [], parent: null }))
  open.value = false
  await nextTick()
  app.unmount()
})
