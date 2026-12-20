import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build } from 'esbuild'

async function loadModule(path) {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL(path, import.meta.url))],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent',
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

const { quietNotesFor, continueNote, HANDED_OVER_NOTE } = await loadModule('../src/utils/continueNotes.ts')
const { deleteConfirmWords } = await loadModule('../src/utils/chatDelete.ts')
const { chatBefore, HANDOVER_HEAD } = await loadModule('../src/utils/channelChats.ts')

const chat = (threadId, offDutyAtIso = '2026-12-14T00:00:00.000Z') => ({ threadId, model: '', startedAtIso: '', offDutyAtIso, seenUntilIso: '' })

test("a new chat's handover shows as one quiet line, never as a message the user wrote", () => {
  const handover = `${HANDOVER_HEAD} You're picking up an ongoing conversation. Here's what it's for, and the latest messages.\n\nWhat it's for: the user's channel “Japan trip”.`
  assert.equal(HANDED_OVER_NOTE, 'Picked up from earlier in this channel')
  assert.equal(continueNote(handover), HANDED_OVER_NOTE)
  assert.equal(continueNote('[Handover]'), null, 'the head alone, as someone might type it, is their message')
  const { notes } = quietNotesFor([{ id: 'u1', role: 'user', text: handover }, { id: 'u2', role: 'user', text: 'Which pass did we pick?' }])
  assert.deepEqual([...notes], [['u1', HANDED_OVER_NOTE]])
})

test('"Earlier in this channel" opens the chat the channel started before the one on show', () => {
  const channel = { chats: [chat('claude-1'), chat('claude-2'), chat('opencode-3', null)] }
  assert.equal(chatBefore(channel, 'opencode-3'), 'claude-2')
  assert.equal(chatBefore(channel, 'claude-2'), 'claude-1')
  assert.equal(chatBefore(channel, 'claude-1'), null, 'the first chat has none before it')
  assert.equal(chatBefore(channel, 'claude-other'), null)
  assert.equal(chatBefore({ threadId: 'claude-legacy' }, 'claude-legacy'), null, 'a channel with one chat has no earlier line')
})

test("deleting a chat that holds part of a channel's conversation warns first; any other chat's words stay as they were", () => {
  assert.equal(deleteConfirmWords('tap'), 'Tap again to delete for good')
  assert.equal(deleteConfirmWords('click'), 'Click again to delete it for good')
  assert.equal(deleteConfirmWords('tap', 'Japan trip'), 'This chat holds part of “Japan trip”. Tap again to delete it and its messages for good')
  assert.equal(deleteConfirmWords('click', 'Japan trip'), 'This chat holds part of “Japan trip”. Click again to delete it and its messages for good')
})

test("the channel view shows one conversation: an earlier chat opens only to be read, and what is typed there goes to the chat on duty", async () => {
  const app = await readFile(new URL('../src/App.vue', import.meta.url), 'utf8')
  assert.match(app, /if \(channel && !\(route\.query\.earlier === '1' && earlierChannelOf\(routeThreadId\.value\)\)\) \{/u, 'a link to any chat of a channel opens the channel, unless it came from "Earlier in this channel"')
  assert.match(app, /router\.push\(\{ name: 'thread', params: \{ threadId \}, query: \{ earlier: '1' \} \}\)/u)
  assert.match(app, /const channel = earlierChannel\.value\n  if \(channel\) \{\n    void sendToChannelOnDuty\(channel\.id, /u, 'a message typed into an earlier chat goes to the chat on duty')
  assert.match(app, /<QuietLine v-if="earlierChannel" class="earlier-chat-note" :text="`What you send here goes to \$\{earlierChannel\.name\}, in its current chat\.`" \/>/u, 'and the chat says so in a quiet line')
  assert.match(app, /const channelNameByThreadId = computed\(\(\) => Object\.fromEntries\(channelList\.value\.flatMap\(\(channel\) => channelChatIds\(channel\)/u, "every chat of a channel stays out of Chats, in the channel's look")
})
