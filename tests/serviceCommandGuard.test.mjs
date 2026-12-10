import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { blockedReason } from '../.claude/hooks/guard-service-commands.mjs'

const hook = fileURLToPath(new URL('../.claude/hooks/guard-service-commands.mjs', import.meta.url))

test('blocks foreground restarts and stops of launchd services', () => {
  for (const command of [
    'launchctl kickstart -k system/com.codexapp.jotham',
    'sudo launchctl kickstart -k gui/$(id -u)/com.codexui.user',
    'npm run build && launchctl kickstart -k gui/501/com.codexui.user',
    'nohup launchctl kickstart -k gui/501/com.codexui.user >/dev/null 2>&1 &',
    'launchctl submit -l restart-once -- /bin/zsh -c "launchctl kickstart -k gui/501/x"',
    'launchctl bootout gui/501/com.codexui.user',
    'launchctl unload ~/Library/LaunchAgents/com.codexui.user.plist',
    "bash -lc 'launchctl kickstart -k gui/501/com.codexui.user'",
    "/bin/zsh -c 'launchctl kickstart -k gui/501/com.codexui.user'",
    "bash <<'EOF'\nlaunchctl kickstart -k gui/501/com.codexui.user\nEOF",
  ]) assert.match(blockedReason(command) ?? '', /^Blocked: `launchctl \w+`.*detached restart script/, command)
})

test('blocks killing processes by name', () => {
  for (const command of ['pkill -f "codex app-server"', 'killall node', 'ps aux | grep vite; pkill vite']) {
    assert.match(blockedReason(command) ?? '', /^Blocked: `(pkill|killall)`.*kill <pid>/, command)
  }
})

test('allows reading service state, killing a checked PID, and mentioning the commands in text', () => {
  for (const command of [
    'launchctl print gui/501/com.codexui.user',
    'launchctl list | grep codexui',
    'ps -p 4242 -o command && kill 4242',
    // Writing a file that mentions the command (this hook blocked exactly this while it was being built).
    "cat > /tmp/prompt.txt <<'EOF'\nRun `launchctl kickstart -k gui/501/x` and report.\nEOF\nwc -l /tmp/prompt.txt",
    'grep -n "launchctl kickstart" AGENTS.md',
    "git commit -m 'Block launchctl kickstart and pkill in chats'",
    "git commit -m 'eval harness: launchctl kickstart is blocked'",
    '~/.local/bin/restart-codexui-detached.sh',
    'npm test',
  ]) assert.equal(blockedReason(command), null, command)
})

test('the hook exits 2 with the reason on stderr, which Claude Code shows the agent', () => {
  const blocked = spawnSync('node', [hook], { input: JSON.stringify({ tool_input: { command: 'launchctl kickstart -k gui/501/x' } }) })
  assert.equal(blocked.status, 2)
  assert.match(blocked.stderr.toString(), /detached restart script/)
  const allowed = spawnSync('node', [hook], { input: JSON.stringify({ tool_input: { command: 'git status' } }) })
  assert.equal(allowed.status, 0)
  assert.equal(allowed.stderr.toString(), '')
})
