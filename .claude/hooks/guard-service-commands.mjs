// Claude Code PreToolUse hook for Bash: blocks commands that restart, stop, or kill services
// from inside a chat. CodexUI may be hosting this very chat, so a foreground restart ends it.
import { pathToFileURL } from 'node:url'

const RESTART =
  'restarts or stops a launchd service from inside this chat. If CodexUI hosts the chat, the ' +
  'restart ends it mid-reply, and a submitted or KeepAlive job can turn into a restart loop. ' +
  'To restart CodexUI, run the detached restart script named in ~/.config/codexui/AGENTS.local.md ' +
  '(template: deployment/macos/restart-codexui-detached.sh.example) once, as the last action of the ' +
  'turn; it waits for this reply to finish. Otherwise leave the restart to the user.'
const KILL_BY_NAME =
  'kills processes by name. Production CodexUI, the Claude host, and the ChatGPT app all run ' +
  'node and `codex app-server` processes here. Find the PID, check it with `ps -p <pid> -o command`, ' +
  'then `kill <pid>`.'

const LAUNCHCTL = /\blaunchctl\s+(?:-\S+\s+)*(kickstart|submit|bootout|unload|kill|stop|remove)\b/
const BY_NAME = /(?:^|[\s;&|(`])(pkill|killall)\b/
const SHELL_WRAPPER = /(?:^|[\s;&|(/])(?:ba|z)?sh\s+-\w*c\b|(?:^|[;&|(]\s*)eval\s|(?:^|[\s;&|(/])osascript\s/

const HEREDOC = /<<-?[ \t]*(['"]?)([A-Za-z_][\w-]*)\1[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g

/** Heredoc bodies are data (a file being written), unless the heredoc feeds a shell. */
function withoutHeredocBodies(command) {
  return command.replace(HEREDOC, (match, _quote, _tag, offset) => {
    const before = command.slice(command.lastIndexOf('\n', offset) + 1, offset)
    return /(?:^|[\s;&|(/])(?:ba|z)?sh\b[^|;&]*$/.test(before) ? match : '<<HEREDOC'
  })
}

/** Text outside quotes, so `grep "launchctl kickstart" AGENTS.md` and commit messages pass. */
function unquoted(command) {
  return command.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "''")
}

export function blockedReason(command) {
  const text = withoutHeredocBodies(command)
  const scopes = [unquoted(text)]
  if (SHELL_WRAPPER.test(text)) scopes.push(text)
  for (const text of scopes) {
    const restart = text.match(LAUNCHCTL)
    if (restart) return `Blocked: \`launchctl ${restart[1]}\` ${RESTART}`
    const byName = text.match(BY_NAME)
    if (byName) return `Blocked: \`${byName[1]}\` ${KILL_BY_NAME}`
  }
  return null
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let input = ''
  for await (const chunk of process.stdin) input += chunk
  const reason = blockedReason(JSON.parse(input || '{}').tool_input?.command ?? '')
  if (reason) {
    process.stderr.write(`${reason}\n`)
    process.exit(2)
  }
}
