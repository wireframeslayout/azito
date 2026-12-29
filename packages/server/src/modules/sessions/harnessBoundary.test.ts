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
