import type { TFunction } from 'i18next';

/** The refusals of the sessions API that have their own wording (`code` in the error body). */
const WORDED_CODES: ReadonlySet<string> = new Set([
  'agent_outdated', 'archived', 'background_running', 'busy', 'earlier_pending', 'folder_moved', 'folder_removed', 'folder_unavailable', 'harness_outdated', 'id_reused', 'isolated_server', 'linger_required',
  'needs_resolution', 'no_project_folder', 'outside_project', 'runner_still_running', 'runner_unreachable', 'server_unreachable', 'session_not_found',
  'settings_pending', 'start_failed', 'trust_required', 'unconfirmed_processes', 'unsupported_server', 'terminal_failed', 'app_control_blocked', 'mux_unavailable', 'owned_by_terminal', 'open_elsewhere', 'conversation_taken', 'terminal_occupied', 'terminal_running',
  'conversation_unknown', 'conversation_missing', 'config_dir_differs',
  'harness_unsupported', 'terminal_unsupported', 'harness_processes_left', 'cli_window_open',
  'waiting_input',
  'draft_uploading', 'draft_sending', 'draft_unknown',
  'reference_not_found', 'too_many_references',
  'thread_archived',
  'reply_not_found', 'not_a_finished_reply', 'fork_not_started', 'fork_unchecked', 'fork_source_missing', 'fork_point_missing', 'fork_incomplete',
]);

export interface SessionRefusal {
  error: string;
  code?: string;
  path?: string;
  /** The starts to confirm (`unconfirmed_processes`). */
  launches?: { generation: number; instance: number }[];
  /** What runs in the CLI window (`terminal_running`, `terminal_occupied`). */
  processes?: string[];
  tasks?: string[];
  /** What each scheduled thing does (`schedules_active`). */
  schedules?: string[];
  /** What `terminal_running` was about: given back to end it. */
  running?: string;
  /** The conversation the CLI said it is in (`conversation_changed`, `conversation_unknown`). */
  harnessSessionId?: string;
  /** What a choice of conversation is about (`conversation_changed`, `conversation_unknown`): given back as it is. */
  seen?: string | null;
  /** The CLI window that is still there (`terminal_failed`). */
  windowId?: number;
  /** The other window that has the conversation open (`open_in_another_window`). */
  window?: string;
  /** The conversation a fork request already made (`id_reused`). */
  sessionId?: number;
  /** The server's limit when it refused because too many chats are running (`too_many_conversations`). */
  limit?: number;
  /** The server the limit belongs to (`too_many_conversations`). */
  serverName?: string;
  /** The chats that are not ended to make room because something is scheduled (`too_many_conversations`). */
  scheduled?: { id: number; number: number; title: string | null }[];
  /** What is still running of a conversation of a harness that cannot be run here (`harness_processes_left`). */
  reason?: string;
  /** The `@W-` references that stopped the message (`reference_not_found`, `too_many_references`). */
  numbers?: string[];
}

export function refusalOf(body: unknown): SessionRefusal | null {
  const value = body as Partial<SessionRefusal> | null;
  return value && typeof value.error === 'string' ? value as SessionRefusal : null;
}

function tooManyText(t: TFunction<'chat'>, refusal: SessionRefusal): string {
  const limit = typeof refusal.limit === 'number'
    ? t('errors.too_many_conversations', { limit: refusal.limit })
    : t('errors.too_many_conversations_without_limit');
  if (!refusal.scheduled?.length) return limit;
  const chats = refusal.scheduled.map(({ number, title }) => (
    title === null ? t('untitled', { number }) : t('errors.scheduledChat', { number, title })
  )).join(t('errors.listSeparator'));
  return `${limit} ${t('errors.scheduledKept', { chats })}`;
}

/** What to tell the person: the worded reason, or else the hub's own sentence. */
export function sessionErrorText(t: TFunction<'chat'>, refusal: SessionRefusal): string {
  if (refusal.error === 'insufficient_resources') return t('errors.insufficient_resources');
  if (refusal.code === 'terminal_failed' && refusal.windowId !== undefined) return t('errors.terminal_failed_window');
  if (refusal.code === 'too_many_conversations') return tooManyText(t, refusal);
  if (refusal.code && WORDED_CODES.has(refusal.code)) return t(`errors.${refusal.code}`, { defaultValue: refusal.error, numbers: refusal.numbers?.join(', '), reason: refusal.reason });
  return refusal.error;
}
