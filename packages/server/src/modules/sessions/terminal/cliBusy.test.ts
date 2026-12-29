import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { IDLE_SCREEN } from '../testing/fakeTerminal';
import { assertCliIdle, type CliFacts } from './cliBusy';

const STARTED = 1_000_000;
const facts = (screen: string, over: Partial<CliFacts> = {}): CliFacts => ({
  claude: { pane: '%1', pids: [1], startMs: STARTED, ids: [], screen, shells: [] },
  tail: { state: 'terminal_final', lastEntryTimestampMs: STARTED + 1 },
  hasPendingQuestion: false,
  background: { running: [], unidentified: false, midTurn: false },
  ...over,
});
const refusal = (given: CliFacts): unknown => {
  try {
    return assertCliIdle(given);
  } catch (err) {
    return err;
  }
};

describe('whether a claude in a terminal may be ended', () => {
  it('is busy while its spinner runs, though the record ends in a reply', () => {
    const working = fs.readFileSync(path.join(__dirname, '../../tasks/execution/runtime/fixtures/claude-2.1.310-linux-working.txt'), 'utf8')
      .replace(/esc to interrupt/gi, '');

    expect(refusal(facts(working))).toMatchObject({ code: 'busy' });
  });

  const todos = Array.from({ length: 7 }, (_, i) => `     ◻ step ${i + 1}`).join('\n');
  it.each([
    ['names the step of a task list in several words', `✽ Fixing authentication bug… (12s · ↓ 1k tokens)\n\n${IDLE_SCREEN}`],
    ['stands over seven lines of a task list', `✻ Working… (3s)\n  ⎿  ◼ step 0\n${todos}\n\n${IDLE_SCREEN}`],
    ['ends at its ellipsis', `· Running the tests…\n\n${IDLE_SCREEN}`],
  ])('is busy while the status line %s', (_name, screen) => {
    expect(refusal(facts(screen))).toMatchObject({ code: 'busy' });
  });

  it('is busy where the record ends mid-turn, whatever the screen shows', () => {
    expect(refusal(facts(IDLE_SCREEN, { background: { running: [], unidentified: false, midTurn: true } }))).toMatchObject({ code: 'busy' });
  });

  it('can be moved after an interrupted turn', () => {
    const interrupted = facts(`  ⎿  Interrupted · What should Claude do instead?\n\n${IDLE_SCREEN}`, { tail: { state: 'terminal_interrupted', lastEntryTimestampMs: STARTED + 1 } });

    expect(refusal(interrupted)).toBeNull();
  });

  it.each([
    ['a shell in the line below the input', `${IDLE_SCREEN}\n  ⏵⏵ bypass permissions on · 1 shell · ↓ to manage`, '1 shell'],
    ['a turn waiting for an agent', `✻ Waiting for 1 background agent to finish\n\n${IDLE_SCREEN}`, 'Waiting for 1 background agent to finish'],
  ])('has background work when the screen shows %s', (_name, screen, shown) => {
    expect(refusal(facts(screen))).toMatchObject({ code: 'background_running', details: { tasks: [shown] } });
  });

  it('is not held by the summary of an earlier turn, which stays on the screen', () => {
    expect(refusal(facts(`✻ Baked for 9s · 1 shell still running\n\n${IDLE_SCREEN}`))).toBeNull();
  });

  const input = (line: string) => IDLE_SCREEN.replace('> ', `> ${line}`);

  it.each(['Try "fix the lint errors"', 'Message @reviewer…', 'Press Enter to edit the selected message'])(
    'shows what may be typed or only suggested: %s',
    (line) => {
      expect(refusal(facts(input(line)))).toMatchObject({ text: line, fingerprint: expect.any(String) });
    },
  );

  it('is busy while a queued message waits', () => {
    expect(refusal(facts(input('Press up to edit queued messages')))).toMatchObject({ code: 'busy' });
  });

  it('takes whether a turn is under way from the record alone, not from the last line shown', () => {
    expect(refusal(facts(IDLE_SCREEN, { tail: { state: 'in_progress', lastEntryTimestampMs: STARTED + 1 } }))).toBeNull();
  });
});
