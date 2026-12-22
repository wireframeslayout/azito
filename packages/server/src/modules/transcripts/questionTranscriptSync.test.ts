import { describe, expect, it, vi } from 'vitest';
import { RecoveryThrottle, watchQuestionScreen, type QuestionSyncDeps } from './questionTranscriptSync';
import { MuxDriverUnavailableError } from '../tmux/MuxCapabilityError';
import type { PendingSnapshot } from '../notifications/InteractionMonitor';
import type { Window } from '../windows/Window';

const WINDOW = { id: 7 } as unknown as Window;
const CONTENT = { toolName: 'AskUserQuestion', questions: [{ question: 'q', multiSelect: false, options: [{ label: 'a' }] }] };
const PENDING: PendingSnapshot = { openedAt: 0, toolUseId: 'toolu_A', content: CONTENT, contentIssue: undefined, blocker: null, paneIndex: 2 };

function build(probe: () => Promise<'shown' | 'gone' | 'ended' | 'unknown' | 'window_not_found'>) {
  const probeQuestionScreen = vi.fn(probe);
  const applyScreenProbe = vi.fn(() => false);
  const warn = vi.fn();
  const deps = {
    interactionMonitor: { applyScreenProbe, getPendingSnapshot: () => PENDING },
    windowInputService: { probeQuestionScreen },
    now: () => 1000,
    warn,
  } as unknown as Pick<QuestionSyncDeps, 'interactionMonitor' | 'windowInputService' | 'now' | 'warn'>;
  return { deps, probeQuestionScreen, applyScreenProbe, warn };
}

describe('watchQuestionScreen', () => {
  it('reads the question\'s own pane first and tells the monitor what it found', async () => {
    const { deps, probeQuestionScreen, applyScreenProbe } = build(async () => 'ended');
    await watchQuestionScreen(deps, new RecoveryThrottle(), WINDOW, PENDING);
    expect(probeQuestionScreen).toHaveBeenCalledWith(7, CONTENT, 2);
    expect(applyScreenProbe).toHaveBeenCalledWith(7, 'toolu_A', 'ended', 1000);
  });

  it('takes an expected failure of the look (the mux is unreachable) as "unknown", logs it, and still returns the question', async () => {
    const { deps, applyScreenProbe, warn } = build(async () => { throw new MuxDriverUnavailableError('misao', 'daemon_unreachable'); });
    expect(await watchQuestionScreen(deps, new RecoveryThrottle(), WINDOW, PENDING)).toBe(PENDING);
    expect(applyScreenProbe).toHaveBeenCalledWith(7, 'toolu_A', 'unknown', 1000);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('does not swallow a programming error', async () => {
    const { deps } = build(async () => { throw new TypeError('bug'); });
    await expect(watchQuestionScreen(deps, new RecoveryThrottle(), WINDOW, PENDING)).rejects.toThrow('bug');
  });
});
