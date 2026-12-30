import path from 'path';
import { claudeReader } from '../../shared/sessionRunner/harness/claudeEvents';
import type { RunnerCommand } from '../../shared/sessionRunner/protocol';
import { controlErrorLine, controlResponseLine } from '../../shared/sessionRunner/records';
import { RUNNER_FILES } from '../../shared/sessionRunner/sessionFiles';
import { ClaudeProcess } from '../ClaudeProcess';
import { ScheduleFile, type ConversationStart } from '../scheduleFile';
import type { HarnessDefinition, HarnessDriver } from './HarnessDriver';

const TITLE_DESCRIPTION_LIMIT = 2000;

/** Which conversation this start is of, as the hub asked `claude` for it. */
function conversationOf(args: string[]): ConversationStart {
  const valueOf = (flag: string): string | null => {
    const at = args.indexOf(flag);
    return at >= 0 ? args[at + 1] ?? null : null;
  };
  // A fork names both: it is a new conversation (`--session-id`) that only reads the one it resumes.
  const [created, resumed] = [valueOf('--session-id'), valueOf('--resume')];
  if (created !== null) return { conversationId: created, resumed: false, forkedFrom: args.includes('--fork-session') ? resumed : null };
  if (resumed !== null) return { conversationId: resumed, resumed: true, forkedFrom: null };
  throw new Error('The spec names no conversation');
}

function claudeLine(command: RunnerCommand): Record<string, unknown> {
  if (command.kind === 'interrupt') return { type: 'control_request', request_id: command.id, request: { subtype: 'interrupt' } };
  if (command.kind === 'stop_task') {
    return { type: 'control_request', request_id: command.id, request: { subtype: 'stop_task', task_id: command.taskId } };
  }
  return { type: 'user', uuid: command.id, message: { role: 'user', content: [{ type: 'text', text: command.text }] } };
}

export function claudeDriverOf(claude: ClaudeProcess): HarnessDriver {
  return {
    get takesInput() { return claude.takesInput; },
    get alive() { return claude.alive; },
    closed: claude.closed,
    deliver: async (command) => {
      try {
        await claude.write(claudeLine(command));
      } catch (err) {
        // A failed write means claude is ending: its exit (with what it said) is reported before this receipt.
        await claude.closed;
        throw err;
      }
    },
    respond: (requestId, response) => claude.write(controlResponseLine(requestId, response)),
    decline: (requestId) => claude.write(controlErrorLine(requestId)),
    setPermissionMode: (requestId, mode) => claude.write({ type: 'control_request', request_id: requestId, request: { subtype: 'set_permission_mode', mode } }),
    title: (requestId, text) => claude.write({
      type: 'control_request',
      request_id: `title:${requestId}`,
      request: { subtype: 'generate_session_title', description: [...text].slice(0, TITLE_DESCRIPTION_LIMIT).join(''), persist: false },
    }),
    refuseInput: () => claude.refuseInput(),
    end: () => claude.end(),
  };
}

export const claudeDefinition: HarnessDefinition = {
  name: 'claude',
  reader: claudeReader,
  openSchedules: (spec, dir, onFailure) => {
    const file = path.join(dir, '..', RUNNER_FILES.schedules);
    const scheduleFile = new ScheduleFile(file, spec.sessionGeneration, spec.instance, onFailure);
    const opened = scheduleFile.open(conversationOf(spec.args), Date.now(), spec.schedulesUnknown);
    return { ...opened, file, save: (state) => scheduleFile.save(state), retry: () => scheduleFile.retry() };
  },
  start: (spec, env, handlers) => {
    const claude = new ClaudeProcess(spec.command, spec.args, spec.cwd, env, { onLine: handlers.onLine, onExit: handlers.onExit });
    handlers.onProcess({ pid: claude.pid, startedAt: claude.startedAt });
    return claudeDriverOf(claude);
  },
};
