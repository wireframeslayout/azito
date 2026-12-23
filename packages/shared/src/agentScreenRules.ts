export type AgentKind = 'claude' | 'codex';
export type PaneAgentState = 'working' | 'idle' | 'blocked' | 'error' | 'unknown';

/**
 * A screen split around Claude Code's prompt box (the `❯` input framed by two
 * `─` rule lines). Real 2.1.263 screens put different evidence in each part:
 * the turn spinner (`✻ Thinking…`) is ABOVE the box, the AskUserQuestion
 * option list is INSIDE it, and the key hints (`Enter to select · Esc to
 * cancel`, `⏸ … esc to interrupt`) are BELOW it in the status area. Rules
 * therefore name the region they read; `all` spans the three.
 */
export interface ScreenInput {
  above: string[];
  promptBox: string[];
  /** Lines under the bottom rule (status bar, key hints). Optional for callers that only have the box. */
  below?: string[];
}

export interface ScreenRule {
  id: string;
  state: PaneAgentState | 'skip';
  priority: number;
  region: 'above' | 'promptBox' | 'below' | 'all';
  test: (lines: string[]) => boolean;
}

const CLAUDE_BODY_SPINNER = '[*·✢✳✶✻✽]';
const CLAUDE_SPINNER_LINE_RE = new RegExp(
  `^\\s*${CLAUDE_BODY_SPINNER}\\s+\\S+.*…(?:\\s+\\(\\d+[smh](?:\\s|·)|\\s*$)`,
);
const CLAUDE_INTERRUPT_LINE_RE = /^\s*[⏸⏵].*esc to interrupt(?:\s|·|$)/i;
const CLAUDE_PROMPT_LINE_RE = /^\s*❯/;
/** `❯ 1. Yes` — the selection cursor of an option list, not the input box. */
const CLAUDE_OPTION_CURSOR_RE = /^\s*❯\s*\d+\./;

const lower = (lines: string[]) => lines.map((l) => l.toLowerCase());
const anyLine = (lines: string[], re: RegExp) => lines.some((l) => re.test(l));
const text = (lines: string[]) => lower(lines).join('\n');

/**
 * The key hint of Claude Code 2.1.355's question panel on a row that is not picked with Enter alone (a check box, the free input). The words are
 * ordinary enough to be in an agent's own text, so they count only as the hint that ends the screen, where a live screen has its input box.
 */
const PANEL_HINT_RE = /(?:space to toggle|enter to submit) · (?:[^·]+ · )?esc to cancel$/;
const endsWithPanelHint = (lines: string[]): boolean =>
  PANEL_HINT_RE.test(lower(lines).map((l) => l.trim()).filter(Boolean).slice(-3).join(' '));

export const CLAUDE_SCREEN_RULES: ScreenRule[] = [
  {
    id: 'transcript_viewer',
    state: 'skip',
    priority: 100,
    region: 'all',
    test: (ls) => text(ls.slice(-3)).includes('showing detailed transcript'),
  },
  {
    id: 'blocked_form',
    state: 'blocked',
    priority: 90,
    region: 'all',
    test: (ls) => {
      const t = text(ls);
      return (
        (t.includes('esc to cancel') && (t.includes('enter to confirm') || t.includes('enter to select'))) ||
        endsWithPanelHint(ls)
      );
    },
  },
  {
    id: 'permission_prompt',
    state: 'blocked',
    priority: 85,
    region: 'all',
    test: (ls) => {
      const t = text(ls);
      return (
        t.includes('do you want to proceed?') ||
        t.includes('requires approval') ||
        (/(❯|1\.)\s*yes/.test(t) && /2\.\s*no/.test(t))
      );
    },
  },
  {
    id: 'api_error',
    state: 'error',
    priority: 60,
    region: 'above',
    test: (ls) => {
      // Only the lines right above the prompt box: stale errors higher up
      // (e.g. right after a follow-up resumes) must not count.
      const t = text(ls.slice(-4));
      // Claude Code keeps working while it auto-retries.
      if (t.includes('retrying in')) return false;
      return (
        t.includes('api error') &&
        (t.includes('request timed out') ||
          t.includes('overloaded') ||
          t.includes('connection error') ||
          t.includes('service unavailable'))
      );
    },
  },
  {
    id: 'interrupt_line',
    state: 'working',
    priority: 70,
    // `⏸ manual mode on · esc to interrupt` is the status bar UNDER the box.
    region: 'all',
    test: (ls) => anyLine(ls, CLAUDE_INTERRUPT_LINE_RE),
  },
  {
    id: 'spinner_line',
    state: 'working',
    priority: 70,
    region: 'above',
    test: (ls) => anyLine(ls, CLAUDE_SPINNER_LINE_RE),
  },
  {
    id: 'background_work',
    state: 'working',
    priority: 65,
    region: 'above',
    test: (ls) => {
      const t = text(ls);
      return (
        /waiting for \d+ background agents/.test(t) ||
        /\d+ mcp tasks? still running/.test(t) ||
        /\(\S*\d+\S*\s*tokens\s*\)/i.test(t)
      );
    },
  },
  {
    id: 'prompt_box_idle',
    state: 'idle',
    priority: 50,
    region: 'promptBox',
    test: (ls) =>
      anyLine(ls, CLAUDE_PROMPT_LINE_RE) &&
      !anyLine(ls, CLAUDE_OPTION_CURSOR_RE) &&
      !text(ls).includes('enter to select') &&
      !text(ls).includes('esc to cancel'),
  },
];

export const CODEX_SCREEN_RULES: ScreenRule[] = [
  {
    id: 'confirm',
    state: 'blocked',
    priority: 90,
    region: 'all',
    test: (ls) => {
      const t = text(ls);
      return (
        t.includes('press enter to confirm or esc to cancel') ||
        t.includes('allow command?') ||
        t.includes('enter to submit')
      );
    },
  },
  {
    id: 'yes_no',
    state: 'blocked',
    priority: 85,
    region: 'all',
    test: (ls) => {
      const t = text(ls);
      return t.includes('[y/n]') || (t.includes('do you want to') && t.includes('yes'));
    },
  },
  {
    id: 'working',
    state: 'working',
    priority: 70,
    region: 'above',
    test: (ls) => /esc to interrupt/.test(text(ls)),
  },
];

export function classifyScreen(agent: AgentKind, input: ScreenInput): PaneAgentState | null {
  const rules = agent === 'claude' ? CLAUDE_SCREEN_RULES : CODEX_SCREEN_RULES;
  const below = input.below ?? [];
  const all = [...input.above, ...input.promptBox, ...below];
  let best: ScreenRule | undefined;
  for (const r of rules) {
    const lines =
      r.region === 'above' ? input.above
      : r.region === 'promptBox' ? input.promptBox
      : r.region === 'below' ? below
      : all;
    if (lines.length === 0) continue;
    if (r.test(lines) && (!best || r.priority > best.priority)) best = r;
  }
  if (!best) return 'unknown';
  return best.state === 'skip' ? null : best.state;
}

export const WORKING_SPINNER_TITLE_RE = /^[⠀-⣿◐◑◒◓✻✶✽✢∗] /;
export const CLAUDE_IDLE_TITLE_RE = /^✳ /;

export function classifyTitle(agent: AgentKind, title: string): PaneAgentState {
  if (title.includes('Action Required')) return 'blocked';
  if (WORKING_SPINNER_TITLE_RE.test(title)) return 'working';
  if (agent === 'claude' && CLAUDE_IDLE_TITLE_RE.test(title)) return 'idle';
  if (agent === 'codex' && title.length > 0) return 'idle';
  return 'unknown';
}

export function splitPromptBox(rows: string[], maxAbove = 12): ScreenInput {
  const isRule = (l: string) => /^\s*─{10,}\s*$/.test(l);
  let bottom = -1;
  let top = -1;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (!isRule(rows[i])) continue;
    if (bottom < 0) {
      bottom = i;
      continue;
    }
    top = i;
    break;
  }
  if (top < 0) {
    return { above: rows.filter((l) => l.trim() !== '').slice(-maxAbove), promptBox: [], below: [] };
  }
  return {
    above: rows
      .slice(0, top)
      .filter((l) => l.trim() !== '')
      .slice(-maxAbove),
    promptBox: rows.slice(top + 1, bottom),
    below: rows.slice(bottom + 1).filter((l) => l.trim() !== ''),
  };
}
