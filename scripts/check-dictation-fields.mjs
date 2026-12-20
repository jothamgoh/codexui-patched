// Every field where Jo writes words has CodexUI's dictation mic: it is a DictationField
// (src/components/content/DictationField.vue), or it is listed below with the reason it has none.
// Fields whose type cannot hold words (dates, times, numbers, checkboxes) are never checked.
// Usage: node scripts/check-dictation-fields.mjs [repo-dir]   (exit 1 when a field has no mic)
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** Input types that hold no prose, so they never get a mic. */
const NON_TEXT_TYPES = new Set([
  'button', 'checkbox', 'color', 'date', 'datetime-local', 'file', 'hidden', 'image',
  'month', 'number', 'radio', 'range', 'reset', 'submit', 'time', 'week',
])

const SEARCH = 'A search box: it filters a list as you type, so a mic adds nothing.'
const PATH = 'A folder path or project name to open, not prose.'

/**
 * Text fields without a DictationField, each with why. `field` is the field's v-model, else its
 * :value, ref, class, aria-label or placeholder, as the failure message prints it.
 */
export const ALLOWED_FIELDS = [
  { file: 'src/components/ui/input/Input.vue', field: 'modelValue', reason: 'The Input primitive that DictationField renders.' },
  { file: 'src/components/ui/textarea/Textarea.vue', field: 'modelValue', reason: 'The Textarea primitive that DictationField renders.' },
  { file: 'src/components/content/DictationField.vue', field: 'pendingText', reason: "DictationField's own box for reviewing the words it heard." },
  { file: 'src/components/content/ThreadComposer.vue', field: 'draft', reason: 'The composer, which has its own mic and voice flow.' },
  { file: 'src/components/content/ThreadConversation.vue', field: 'responseAnnotationDraft', reason: 'The comment on a highlighted reply, which has its own Speak button.' },
  { file: 'src/components/content/RequestUserInputCard.vue', field: 'answer.text', reason: 'The secret answer (a password field); spoken secrets would be sent for transcription.' },
  { file: 'src/components/content/UnifiedProviderStatus.vue', field: 'claudeCode', reason: 'A sign-in code pasted from Claude, not prose.' },
  { file: 'src/components/content/settings/OpenCodeProviderPage.vue', field: 'apiKey', reason: "A provider's API key, a secret in a masked field; spoken, it would be sent for transcription." },
  { file: 'src/components/content/settings/OpenCodeProviderPage.vue', field: 'pastedCode', reason: 'A sign-in code or address pasted back from a provider, not prose.' },
  { file: 'src/components/content/settings/OpenCodeProviderPage.vue', field: 'answers[question.key]', reason: "A provider's sign-in question, such as its company address, not prose." },
  { file: 'src/components/content/ComposerDropdown.vue', field: 'addDraft', reason: PATH },
  { file: 'src/components/content/chrome/FolderPickerPanel.vue', field: 'addDraft', reason: PATH },
  { file: 'src/components/content/ChatSearchDialog.vue', field: 'query', reason: SEARCH },
  { file: 'src/components/content/ComposerDropdown.vue', field: 'searchQuery', reason: SEARCH },
  { file: 'src/components/content/ComposerSearchDropdown.vue', field: 'searchQuery', reason: SEARCH },
  { file: 'src/components/content/ComposerSkillPicker.vue', field: 'query', reason: SEARCH },
  { file: 'src/components/content/PluginsHub.vue', field: 'query', reason: SEARCH },
  { file: 'src/components/content/SkillsHub.vue', field: 'query', reason: SEARCH },
  { file: 'src/components/content/WorkspaceReviewPanel.vue', field: 'branchQuery', reason: SEARCH },
  { file: 'src/components/content/WorkspaceSummaryButton.vue', field: 'branchQuery', reason: SEARCH },
  { file: 'src/components/content/chrome/FolderPickerPanel.vue', field: 'searchQuery', reason: SEARCH },
  { file: 'src/components/content/chrome/ComposerSkillsSheet.vue', field: 'query', reason: SEARCH },
  { file: 'src/components/content/tasks/TasksScreen.vue', field: 'query', reason: SEARCH },
  { file: 'src/components/content/settings/OpenCodeProvidersPage.vue', field: 'query', reason: SEARCH },
  { file: 'src/components/sidebar/DesktopSidebar.vue', field: 'channelQuery', reason: SEARCH },
]

const FIELD_TAG = /<(textarea|Textarea|input|Input)(?=[\s/>])/g

/** The template, with comments blanked out so their tags don't count; lines stay where they were. */
function templateOf(source) {
  const start = source.indexOf('<template')
  const end = source.lastIndexOf('</template>')
  if (start < 0 || end < start) return { text: '', offset: 0 }
  const text = source.slice(start, end).replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, ' '))
  return { text, offset: start }
}

/** A tag's attributes from just after its name to its closing `>`, which may sit after quoted `>`s. */
function readAttributes(text, from) {
  const attributes = new Map()
  let index = from
  while (index < text.length) {
    while (/\s/.test(text[index] ?? '')) index += 1
    if (text[index] === '>' || text.startsWith('/>', index)) break
    const name = /^[^\s=/>]+/.exec(text.slice(index))?.[0]
    if (!name) { index += 1; continue }
    index += name.length
    let value = ''
    if (text[index] === '=') {
      index += 1
      const quote = text[index]
      if (quote === '"' || quote === "'") {
        const close = text.indexOf(quote, index + 1)
        value = text.slice(index + 1, close < 0 ? text.length : close)
        index = close < 0 ? text.length : close + 1
      } else {
        value = /^[^\s>]*/.exec(text.slice(index))?.[0] ?? ''
        index += value.length
      }
    }
    attributes.set(name, value)
  }
  return attributes
}

/** How a field is named in messages and in ALLOWED_FIELDS. */
function fieldKey(attributes) {
  for (const name of ['v-model', ':value', 'v-bind:value', 'ref', 'class', 'aria-label', ':aria-label', 'placeholder', ':placeholder']) {
    const value = attributes.get(name)?.trim()
    if (value) return value
  }
  return '(unnamed)'
}

/** The text fields in one .vue file: { line, tag, key }. */
export function textFieldsIn(source) {
  const { text, offset } = templateOf(source)
  const fields = []
  for (const match of text.matchAll(FIELD_TAG)) {
    const attributes = readAttributes(text, match.index + match[0].length)
    const type = attributes.get('type')?.trim().toLowerCase()
    if (type && NON_TEXT_TYPES.has(type) && !attributes.has(':type')) continue
    const line = source.slice(0, offset + match.index).split('\n').length
    fields.push({ line, tag: match[1], key: fieldKey(attributes) })
  }
  return fields
}

function vueFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : vueFiles(path)
    return entry.name.endsWith('.vue') ? [path] : []
  })
}

/** Text fields without a mic, and allow-list entries that match no field; [] when all is well. */
export function dictationFieldProblems(root, allowed = ALLOWED_FIELDS) {
  const problems = []
  const used = new Set()
  for (const path of vueFiles(join(root, 'src')).sort()) {
    const file = relative(root, path).split('\\').join('/')
    for (const field of textFieldsIn(readFileSync(path, 'utf8'))) {
      const entry = allowed.find((candidate) => candidate.file === file && candidate.field === field.key)
      if (entry) {
        used.add(entry)
        continue
      }
      problems.push(`${file}:${String(field.line)}: <${field.tag}> "${field.key}" is a text field without a mic: use DictationField, or add the field to the allow-list in scripts/check-dictation-fields.mjs with a reason.`)
    }
  }
  for (const entry of allowed) {
    if (!entry.reason?.trim()) problems.push(`${entry.file}: allow-list entry "${entry.field}" needs a reason.`)
    if (!used.has(entry)) problems.push(`${entry.file}: allow-list entry "${entry.field}" matches no field; remove it.`)
  }
  return problems
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const root = process.argv[2] ?? fileURLToPath(new URL('..', import.meta.url))
  const problems = dictationFieldProblems(root)
  for (const problem of problems) console.log(problem)
  process.exit(problems.length > 0 ? 1 : 0)
}
