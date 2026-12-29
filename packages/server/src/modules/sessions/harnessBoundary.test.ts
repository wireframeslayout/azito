// What the common side does is asked of the conversation's harness: none of Claude Code's own names are written there.
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const COMMON = [
  'SessionRunners.ts', 'SessionService.ts', 'host/LocalRunnerHost.ts', 'host/RunnerDirectory.ts', 'conversationExists.ts',
  'SessionTranscript.ts', 'subagentRoutes.ts', 'serverReady.ts',
];

/** Its arguments, program, environment variables, folder, kind of transcript, and the functions that know them. */
const CLAUDE_ONLY = /--(session-id|resume|mcp-config|permission-mode|allowedTools|model|effort)|CLAUDE_CONFIG_DIR|ANTHROPIC_|['"`]claude['"`]|\.claude['"`]|Claude Code|claudeCommand|buildClaude|isClaude|claudeArgs|harnessGate/;

const code = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');

describe('the common side of the conversations', () => {
  it.each(COMMON)('%s names nothing of Claude Code', (file) => {
    expect(code(fs.readFileSync(path.join(__dirname, file), 'utf8')).match(CLAUDE_ONLY)?.[0] ?? null).toBeNull();
  });
});

/** What opens a conversation in a terminal and takes it back: its command line, trust and program are the harness's. */
const TERMINAL = ['SessionHandoff.ts', 'terminal/SessionTerminal.ts'];

const CLAUDE_CLI = /buildCliLaunch|ensureClaudeTrust|CLAUDE_|isClaude|['"`]claude['"`]/;

describe('what opens a conversation in a terminal', () => {
  it.each(TERMINAL)('%s knows no command line of Claude Code', (file) => {
    expect(code(fs.readFileSync(path.join(__dirname, file), 'utf8')).match(CLAUDE_CLI)?.[0] ?? null).toBeNull();
  });
});

/** What reads a runner's records, or drives the harness: only the common events, never the shape of a line of Claude Code. */
const EVENTS_ONLY = ['../../runner/Conversation.ts', '../../runner/HubConnection.ts', '../../runner/runSession.ts', 'applyRunnerRecord.ts', 'requests/SessionRequests.ts'];

const CLAUDE_LINES = /control_(request|response|cancel)|command_(lifecycle|uuid)|can_use_tool|background_tasks|terminal_reason|user_message_uuid|stream_event|wakeup_source|AskUserQuestion|['"](result|init)['"]/;

describe('what only the common events reach', () => {
  it.each(EVENTS_ONLY)('%s reads no line of Claude Code', (file) => {
    expect(code(fs.readFileSync(path.join(__dirname, file), 'utf8')).match(CLAUDE_LINES)?.[0] ?? null).toBeNull();
  });
});
