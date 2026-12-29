/**
 * The reasons a message between conversations is waiting or failed, sorted into the groups the screen words. A reason is a
 * code, sometimes with `: detail` after it; one in no group (a new code, or a sentence) gets the general wording.
 */
const MESSAGE_REASONS = {
  stalled: [
    'needs_resolution', 'earlier_pending', 'settings_pending', 'not_delivered_yet', 'conversation_conflict',
    'fork_point_missing', 'fork_incomplete', 'conversation_missing', 'fork_source_missing', 'unconfirmed_processes',
    'not_sent_after_break', 'trust_required', 'no_project_folder', 'folder_moved', 'folder_unavailable', 'outside_project',
    'isolated_server', 'server_not_found',
  ],
  busy: ['too_many_conversations'],
  serverUnreachable: ['server_unreachable'],
  agentNotRunning: ['claude_not_running', 'agent_not_running', 'ENOENT', 'socket_closed', 'socket_error', 'ECONNREFUSED'],
  notNow: [
    'claude_not_verified', 'agent_not_verified', 'timeout', 'codex_error', 'ledger_error', 'owned_by_terminal',
    'runner_unreachable', 'runner_still_running', 'conversation_moving', 'hub_stopping', 'output_limit', 'EACCES',
  ],
  openTwice: ['session_ambiguous', 'open_elsewhere'],
  outdated: ['agent_outdated', 'harness_outdated'],
  noWake: ['no_wake_path', 'terminal_not_supported', 'own_settings'],
  unread: ['unread_in_terminal'],
  // Unread in a terminal the recipient no longer is in (moved to the chat): nothing there is waiting for an answer.
  unreadMoved: ['unread_moved'],
  // The terminal was opened without the setting that takes a notice unasked.
  restartNeeded: ['restart_needed'],
  messagingOff: ['messaging_off'],
  gone: ['archived', 'conversation_not_found', 'session_not_found'],
  deliveryUnknown: ['delivery_unknown'],
} as const satisfies Record<string, readonly string[]>;

export type MessageReasonGroup = keyof typeof MESSAGE_REASONS;

export const MESSAGE_REASON_GROUPS = Object.keys(MESSAGE_REASONS) as MessageReasonGroup[];

export function messageReasonGroup(reason: string): MessageReasonGroup | null {
  const code = reason.split(':', 1)[0];
  return MESSAGE_REASON_GROUPS.find((group) => (MESSAGE_REASONS[group] as readonly string[]).includes(code)) ?? null;
}
