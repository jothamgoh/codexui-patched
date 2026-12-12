/** The scheduled-task tool Codex chats get as a dynamic tool. AutomationService answers its calls. */
export const AUTOMATION_DYNAMIC_TOOL_SPEC = {
  name: 'automation_update',
  description:
    'Create, propose, edit, pause, resume, delete, or view scheduled tasks. Use suggest_create/suggest_update when the user has not explicitly confirmed the exact task. Use create/update/delete only after an explicit request or confirmation. When the user confirms an existing suggestion, call create/update with the same task details so the proposal becomes the confirmed task; do not propose it again.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['action'],
    properties: {
      action: {
        type: 'string',
        enum: ['create', 'suggest_create', 'update', 'suggest_update', 'delete', 'view'],
      },
      automationId: { type: 'string' },
      task: {
        type: 'object',
        additionalProperties: false,
        properties: {
          name: { type: 'string' },
          prompt: { type: 'string' },
          status: { type: 'string', enum: ['ACTIVE', 'PAUSED'] },
          kind: { type: 'string', enum: ['heartbeat', 'cron'] },
          scheduleType: {
            type: 'string',
            enum: ['recurring', 'once'],
            description: 'Use recurring for an RRULE schedule or once for one exact run.',
          },
          rrule: {
            type: 'string',
            description: 'For recurring tasks, an RFC 5545 RRULE without the RRULE: prefix. Wall-clock hours and weekdays are Singapore time (Asia/Singapore, GMT+8), for example FREQ=DAILY;BYHOUR=9;BYMINUTE=0.',
          },
          runAtIso: {
            type: 'string',
            description: 'For one-time tasks, the exact future ISO 8601 date-time to run, including an offset.',
          },
          cwd: { type: 'string' },
          targetThreadId: { type: 'string' },
          executionEnvironment: { type: 'string', enum: ['local', 'worktree'] },
          model: { type: 'string' },
          reasoningEffort: {
            type: 'string',
            enum: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
          },
          notificationPolicy: { type: 'string', enum: ['always', 'failure', 'never'] },
          timezone: { type: 'string' },
        },
      },
    },
  },
} satisfies Record<string, unknown>

/** What a Codex chat with automation_update is told about it. */
export const AUTOMATION_TOOL_INSTRUCTIONS =
  'You can manage scheduled tasks with automation_update. For an unconfirmed or ambiguous schedule, propose it first. Existing-chat tasks use kind heartbeat and the current thread ID. New-chat project tasks use kind cron and a cwd. Use scheduleType recurring plus an RRULE for repeating work. Use scheduleType once plus runAtIso for a one-time task. Interpret RRULE wall-clock time and one-time requests in Singapore time (Asia/Singapore, GMT+8).'
