// Reads the Codex desktop app's bundle (Codex.app, or the Codex webview inside ChatGPT.app) so
// UI work can start from what the desktop app does. Reads app.asar directly: no download needed.
//   node scripts/codex-app-bundle.mjs info
//   node scripts/codex-app-bundle.mjs search <text> [--context 300] [--limit 20] [--in webview/assets]
//   node scripts/codex-app-bundle.mjs extract [prefix ...]   default: webview/assets .vite/build package.json
// Set CODEX_APP_BUNDLE=/path/to/app.asar to read another bundle.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'

const APPS = ['/Applications/Codex.app', '/Applications/ChatGPT.app']
const DEFAULT_PREFIXES = ['webview/assets', '.vite/build']
const TEXT_FILE = /\.(m?js|cjs|json|css|html|txt)(\.codex-gzip|\.gz)?$/

export function findBundle(env = process.env) {
  if (env.CODEX_APP_BUNDLE) return env.CODEX_APP_BUNDLE
  for (const app of APPS) {
    const asar = join(app, 'Contents/Resources/app.asar')
    if (existsSync(asar)) return asar
  }
  throw new Error('No Codex desktop bundle: install Codex.app or ChatGPT.app, or set CODEX_APP_BUNDLE')
}

export function openAsar(path) {
  const fd = openSync(path, 'r')
  const head = Buffer.alloc(16)
  readSync(fd, head, 0, 16, 0)
  const json = Buffer.alloc(head.readUInt32LE(12))
  readSync(fd, json, 0, json.length, 16)
  const base = 8 + head.readUInt32LE(4)
  const files = []
  const walk = (node, prefix) => {
    for (const [name, entry] of Object.entries(node.files ?? {})) {
      const file = prefix ? `${prefix}/${name}` : name
      if (entry.files) walk(entry, file)
      else if (!entry.link) files.push({ path: file, size: entry.size, offset: entry.unpacked ? null : Number(entry.offset) })
    }
  }
  walk(JSON.parse(json.toString()), '')
  const read = (file) => {
    if (file.offset === null) return readFileSync(`${path}.unpacked/${file.path}`)
    const content = Buffer.alloc(file.size)
    readSync(fd, content, 0, file.size, base + file.offset)
    // Locale strings ship gzipped (*.json.codex-gzip); search and extract them as text.
    return content[0] === 0x1f && content[1] === 0x8b ? gunzipSync(content) : content
  }
  const version = () => {
    const pkg = files.find((file) => file.path === 'package.json')
    return pkg ? JSON.parse(read(pkg).toString()).version : 'unknown'
  }
  return { path, files, read, version, close: () => closeSync(fd) }
}

const under = (path, prefixes) => prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))

export function* search(bundle, text, { prefixes = DEFAULT_PREFIXES, context = 300, limit = 20 } = {}) {
  const needle = Buffer.from(text)
  let found = 0
  for (const file of bundle.files) {
    if (!TEXT_FILE.test(file.path) || !under(file.path, prefixes)) continue
    const content = bundle.read(file)
    for (let at = content.indexOf(needle); at !== -1; at = content.indexOf(needle, at + needle.length)) {
      yield {
        file: file.path,
        offset: at,
        before: content.subarray(Math.max(0, at - context), at).toString(),
        after: content.subarray(at + needle.length, at + needle.length + context).toString(),
      }
      if (++found >= limit) return
    }
  }
}

export function extract(bundle, prefixes = [...DEFAULT_PREFIXES, 'package.json'], root = join(tmpdir(), 'codex-app-bundle')) {
  const app = basename(dirname(dirname(dirname(bundle.path)))).replace(/\.app$/, '') || 'bundle'
  const target = join(root, `${app}-${bundle.version()}`)
  for (const file of bundle.files) {
    if (!under(file.path, prefixes)) continue
    const destination = join(target, file.path)
    if (existsSync(destination)) continue
    mkdirSync(dirname(destination), { recursive: true })
    writeFileSync(destination, bundle.read(file))
  }
  return target
}

function main(argv) {
  const [command, ...rest] = argv
  const options = { prefixes: [], context: 300, limit: 20 }
  const words = []
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === '--context') options.context = Number(rest[++i])
    else if (rest[i] === '--limit') options.limit = Number(rest[++i])
    else if (rest[i] === '--in') options.prefixes.push(rest[++i])
    else words.push(rest[i])
  }
  const bundle = openAsar(findBundle())
  try {
    if (command === 'info') {
      console.log(`bundle: ${bundle.path}\nversion: ${bundle.version()}\nfiles: ${bundle.files.length}`)
      for (const prefix of DEFAULT_PREFIXES) console.log(`${prefix}: ${bundle.files.filter((file) => under(file.path, [prefix])).length} files`)
    } else if (command === 'search' && words.length) {
      const prefixes = options.prefixes.length ? options.prefixes : DEFAULT_PREFIXES
      let count = 0
      for (const hit of search(bundle, words.join(' '), { ...options, prefixes })) {
        count += 1
        console.log(`${hit.file} @${hit.offset}\n…${hit.before}⟦${words.join(' ')}⟧${hit.after}…\n`)
      }
      if (!count) console.log(`no match in ${prefixes.join(', ')}`)
    } else if (command === 'extract') {
      console.log(extract(bundle, words.length ? words : undefined))
    } else {
      console.log('usage: codex-app-bundle.mjs info | search <text> [--context N] [--limit N] [--in prefix] | extract [prefix ...]')
      process.exitCode = 2
    }
  } finally {
    bundle.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2))
