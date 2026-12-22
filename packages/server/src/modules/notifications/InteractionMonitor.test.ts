import { describe, it, expect, vi, beforeEach } from 'vitest';
import { InteractionMonitor, UNSEEN_PICKER_GRACE_MS, type InteractionSignal } from './InteractionMonitor';
import type { IWindowRepository, Window } from '../windows/Window';

function makeWindow(overrides: Partial<Window> = {}): Window {
  return {
    id: 1,
    ownerType: 'project',
    projectId: 1,
    taskId: null,
    serverName: 'local',
    tmuxTarget: 'azito:agent-1.1',
    label: 'agent-1',
    labelSource: 'auto',
    isPrimary: false,
    windowType: 'agent',
    workerType: 'claude',
    workerModel: null,
    agentSessionId: null,
    launchCommand: null,
    workingDirectory: null,
    paneLayout: null,
    sleeping: false,
    createdAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeSignal(overrides: Partial<InteractionSignal> = {}): InteractionSignal {
  return {
    serverName: 'local',
    target: { sessionName: 'azito', windowIndex: 1, windowName: 'agent-1', paneIndex: 1 },
    event: 'open',
    timestamp: Date.now(),
    ...overrides,
  };
}

const T0 = 1_000_000;

describe('InteractionMonitor', () => {
  let findAll: ReturnType<typeof vi.fn<() => Window[]>>;
  let findById: ReturnType<typeof vi.fn<(id: number) => Window | undefined>>;
  let monitor: InteractionMonitor;

  beforeEach(() => {
    findAll = vi.fn<() => Window[]>().mockReturnValue([makeWindow()]);
    findById = vi.fn<(id: number) => Window | undefined>().mockReturnValue(makeWindow());
    monitor = new InteractionMonitor({ findAll, findById } as unknown as IWindowRepository);
  });

  it('a signal naming an already-resolved window id opens that window without matching tmux coordinates', () => {
    findAll.mockReturnValue([]);
    monitor.recordSignal(makeSignal({ target: { windowId: 1, paneIndex: 1 }, timestamp: T0 }));
    expect(monitor.getPendingSnapshot(1) !== undefined).toBe(true);
  });

  it('a resolved window id that no longer exists is not pending', () => {
    findById.mockReturnValue(undefined);
    monitor.recordSignal(makeSignal({ target: { windowId: 1, paneIndex: 1 }, timestamp: T0 }));
    expect(monitor.getPendingSnapshot(1) !== undefined).toBe(false);
  });

  it('is not pending before any signal', () => {
    expect(monitor.getPendingSnapshot(1) !== undefined).toBe(false);
  });

  it('open -> pending, resolved against the windows table', () => {
    monitor.recordSignal(makeSignal({ timestamp: T0 }));
    expect(monitor.getPendingSnapshot(1) !== undefined).toBe(true);
  });

  it('is ignored when window resolution fails (no matching window)', () => {
    findAll.mockReturnValue([]);
    monitor.recordSignal(makeSignal({ timestamp: T0 }));
    expect(monitor.getPendingSnapshot(1) !== undefined).toBe(false);
  });

  it('is ignored when the signal names a different server', () => {
    monitor.recordSignal(makeSignal({ serverName: 'other', timestamp: T0 }));
    expect(monitor.getPendingSnapshot(1) !== undefined).toBe(false);
  });

  it('is ignored when the pane suffix does not match', () => {
    monitor.recordSignal(makeSignal({ target: { sessionName: 'azito', windowIndex: 1, windowName: 'agent-1', paneIndex: 2 }, timestamp: T0 }));
    expect(monitor.getPendingSnapshot(1) !== undefined).toBe(false);
  });

  it('does not expire by the clock: a question open for a day is still pending', () => {
    monitor.recordSignal(makeSignal({ timestamp: T0 }));
    expect(monitor.getPendingSnapshot(1) !== undefined).toBe(true);
    vi.useFakeTimers();
    try {
      vi.setSystemTime(T0 + 24 * 60 * 60 * 1000);
      expect(monitor.getPendingSnapshot(1) !== undefined).toBe(true);
      expect(monitor.getPendingSnapshot(1)?.openedAt).toBe(T0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('recordSignal reports how many windows matched, 0 for a signal naming none', () => {
    expect(monitor.recordSignal(makeSignal({ timestamp: T0 }))).toBe(1);
    findAll.mockReturnValue([]);
    expect(monitor.recordSignal(makeSignal({ timestamp: T0 }))).toBe(0);
  });

  it('an open signal sweeps entries of windows that no longer exist', () => {
    findAll.mockReturnValue([makeWindow({ id: 1 }), makeWindow({ id: 2, tmuxTarget: 'azito:agent-2.1' })]);
    findById.mockImplementation((id) => makeWindow({ id }));
    monitor.recordSignal(makeSignal({ timestamp: T0 }));
    expect(monitor.getPendingSnapshot(1) !== undefined).toBe(true);

    findById.mockImplementation((id) => (id === 1 ? undefined : makeWindow({ id })));
    monitor.recordSignal(makeSignal({ target: { sessionName: 'azito', windowIndex: 2, windowName: 'agent-2', paneIndex: 1 }, timestamp: T0 + 1 }));

    // window 1 is gone: its entry was dropped by the sweep, not just hidden by the read
    findById.mockImplementation((id) => makeWindow({ id }));
    expect(monitor.getPendingSnapshot(1) !== undefined).toBe(false);
  });

  describe('releaseOnAgentProgress', () => {
    it('closes the question of the pane that made progress', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0 }));
      expect(monitor.releaseOnAgentProgress({ serverName: 'local', target: { sessionName: 'azito', windowIndex: 1, windowName: 'agent-1', paneIndex: 1 } })).toBe(1);
      expect(monitor.getPendingSnapshot(1) !== undefined).toBe(false);
    });

    it('leaves the question alone when another pane of the window made progress', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0 }));
      findAll.mockReturnValue([makeWindow({ tmuxTarget: 'azito:agent-1' })]);
      expect(monitor.releaseOnAgentProgress({ serverName: 'local', target: { sessionName: 'azito', windowIndex: 1, windowName: 'agent-1', paneIndex: 2 } })).toBe(0);
      expect(monitor.getPendingSnapshot(1) !== undefined).toBe(true);
    });

    it('closes by resolved window id (misao)', () => {
      monitor.recordSignal(makeSignal({ target: { windowId: 1, paneIndex: 1 }, timestamp: T0 }));
      monitor.releaseOnAgentProgress({ serverName: 'local', target: { windowId: 1, paneIndex: 1 } });
      expect(monitor.getPendingSnapshot(1) !== undefined).toBe(false);
    });

    it('releases every sibling row of the window', () => {
      findAll.mockReturnValue([makeWindow(), makeWindow({ id: 2, ownerType: 'task', taskId: 5 })]);
      findById.mockImplementation((id) => makeWindow({ id }));
      monitor.recordSignal(makeSignal({ timestamp: T0 }));
      monitor.releaseOnAgentProgress({ serverName: 'local', target: { sessionName: 'azito', windowIndex: 1, windowName: 'agent-1', paneIndex: 1 } });
      expect(monitor.getPendingSnapshot(1) !== undefined).toBe(false);
      expect(monitor.getPendingSnapshot(2) !== undefined).toBe(false);
    });

    it('does nothing when nothing is open', () => {
      expect(monitor.releaseOnAgentProgress({ serverName: 'local', target: { windowId: 1, paneIndex: 1 } })).toBe(0);
    });

    describe('the time the hooks fired at', () => {
      const progress = (occurredAtMs?: number) => ({ serverName: 'local', target: { windowId: 1, paneIndex: 1 }, ...(occurredAtMs === undefined ? {} : { occurredAtMs }) });
      const open = (occurredAtMs?: number) => monitor.recordSignal(makeSignal({ target: { windowId: 1, paneIndex: 1 }, timestamp: T0, ...(occurredAtMs === undefined ? {} : { occurredAtMs }) }));

      it('keeps a question open when the progress signal happened before it opened and only arrived after (reverse arrival)', () => {
        open(5_000);
        expect(monitor.releaseOnAgentProgress(progress(4_990))).toBe(0);
        expect(monitor.getPendingSnapshot(1) !== undefined).toBe(true);
      });

      it('closes the question when the progress signal happened after it opened', () => {
        open(5_000);
        expect(monitor.releaseOnAgentProgress(progress(5_010))).toBe(1);
        expect(monitor.getPendingSnapshot(1) !== undefined).toBe(false);
      });

      it('closes the question when both happened in the same millisecond', () => {
        open(5_000);
        expect(monitor.releaseOnAgentProgress(progress(5_000))).toBe(1);
      });

      it('an untimed signal from an older hook closes the question as it always did', () => {
        open(5_000);
        expect(monitor.releaseOnAgentProgress(progress())).toBe(1);
      });

      it('a question opened by an older hook (untimed) is closed by a timed signal', () => {
        open();
        expect(monitor.releaseOnAgentProgress(progress(1))).toBe(1);
      });

      it('a later contentless signal keeps the time of the question it joined', () => {
        open(5_000);
        monitor.recordSignal(makeSignal({ target: { windowId: 1, paneIndex: 1 }, timestamp: T0 + 60_000, occurredAtMs: 65_000 }));
        expect(monitor.releaseOnAgentProgress(progress(4_990))).toBe(0);
        expect(monitor.releaseOnAgentProgress(progress(30_000))).toBe(1);
      });
    });
  });

  it('clear() authoritatively closes a pending signal', () => {
    monitor.recordSignal(makeSignal({ timestamp: T0 }));
    expect(monitor.getPendingSnapshot(1) !== undefined).toBe(true);

    monitor.clear(1);
    expect(monitor.getPendingSnapshot(1) !== undefined).toBe(false);
  });

  it('a cancel signal closes a pending open', () => {
    monitor.recordSignal(makeSignal({ event: 'open', timestamp: T0 }));
    expect(monitor.getPendingSnapshot(1) !== undefined).toBe(true);

    monitor.recordSignal(makeSignal({ event: 'cancel', timestamp: T0 }));
    expect(monitor.getPendingSnapshot(1) !== undefined).toBe(false);
  });

  it('is not pending once the window disappears from the windows table', () => {
    monitor.recordSignal(makeSignal({ timestamp: T0 }));
    expect(monitor.getPendingSnapshot(1) !== undefined).toBe(true);

    findById.mockReturnValue(undefined);
    expect(monitor.getPendingSnapshot(1) !== undefined).toBe(false);
  });

  describe('sibling windows sharing the same tmux target', () => {
    // A project-owned window row and a task-owned window row can both point
    // at the same tmux target (same serverName+session+windowIndex+pane) —
    // the signal must mark both pending, and clearing either one must clear
    // both (mirrors AgentActivityMonitor.recordHookSignal's "every matching
    // row" behavior).
    function makeSiblingWindows(): Window[] {
      return [
        makeWindow({ id: 1, ownerType: 'project', tmuxTarget: 'azito:agent-1.1' }),
        makeWindow({ id: 2, ownerType: 'task', taskId: 5, tmuxTarget: 'azito:agent-1.1' }),
      ];
    }

    it('recordSignal marks every matching window pending, not just the first', () => {
      findAll.mockReturnValue(makeSiblingWindows());
      findById.mockImplementation((id: number) => makeSiblingWindows().find((w) => w.id === id));

      monitor.recordSignal(makeSignal({ timestamp: T0 }));

      expect(monitor.getPendingSnapshot(1) !== undefined).toBe(true);
      expect(monitor.getPendingSnapshot(2) !== undefined).toBe(true);
    });

    it('clear(windowId) also clears sibling window IDs sharing the same tmux target', () => {
      findAll.mockReturnValue(makeSiblingWindows());
      findById.mockImplementation((id: number) => makeSiblingWindows().find((w) => w.id === id));

      monitor.recordSignal(makeSignal({ timestamp: T0 }));
      expect(monitor.getPendingSnapshot(1) !== undefined).toBe(true);
      expect(monitor.getPendingSnapshot(2) !== undefined).toBe(true);

      monitor.clear(1);

      expect(monitor.getPendingSnapshot(1) !== undefined).toBe(false);
      expect(monitor.getPendingSnapshot(2) !== undefined).toBe(false);
    });

    it('clear(windowId) with no live pending entry is a no-op (falls back to clearing just that id)', () => {
      findAll.mockReturnValue(makeSiblingWindows());
      findById.mockImplementation((id: number) => makeSiblingWindows().find((w) => w.id === id));

      expect(() => monitor.clear(1)).not.toThrow();
      expect(monitor.getPendingSnapshot(1) !== undefined).toBe(false);
      expect(monitor.getPendingSnapshot(2) !== undefined).toBe(false);
    });
  });

  describe('getPendingSnapshot().openedAt', () => {
    it('is undefined before any signal', () => {
      expect(monitor.getPendingSnapshot(1)?.openedAt).toBeUndefined();
    });

    it('returns the signal timestamp while pending', () => {
      monitor.recordSignal(makeSignal({ timestamp: 1_000_000 }));
      expect(monitor.getPendingSnapshot(1)?.openedAt).toBe(1_000_000);
    });

    it('is undefined after clear()', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0 }));
      monitor.clear(1);
      expect(monitor.getPendingSnapshot(1)?.openedAt).toBeUndefined();
    });
  });
  describe('質問内容（content）', () => {
    const content = {
      toolName: 'AskUserQuestion',
      questions: [{ question: 'どれ?', multiSelect: false, options: [{ label: 'はい' }, { label: 'いいえ' }] }],
    };

    it('content 付きシグナルの内容を保持する', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content }));
      expect(monitor.getPendingSnapshot(1)?.content).toEqual(content);
    });

    it('content なしシグナルでは内容を持たない（バナーへ退化）', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0 }));
      expect(monitor.getPendingSnapshot(1)?.content).toBeUndefined();
    });

    it('後から来た content なしシグナルは保持済み content を消さない', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content }));
      monitor.recordSignal(makeSignal({ timestamp: T0 + 60_000 }));
      expect(monitor.getPendingSnapshot(1)?.content).toEqual(content);
    });

    it('ID の無い質問への content なしシグナル（念押し）は、同じペインなら openedAt と内容を引き継ぐ', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content, occurredAtMs: 500 }));
      monitor.recordSignal(makeSignal({ timestamp: T0 + 60_000, occurredAtMs: 900 }));
      expect(monitor.getPendingSnapshot(1)).toMatchObject({ openedAt: T0, content, toolUseId: undefined });
    });

    it('同じ ID の質問への信号は openedAt を保ち、内容を更新する', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content, toolUseId: 'toolu_A' }));
      monitor.recordSignal(makeSignal({ timestamp: T0 + 5, content, toolUseId: 'toolu_A' }));
      expect(monitor.getPendingSnapshot(1)).toMatchObject({ openedAt: T0, toolUseId: 'toolu_A' });
      expect(monitor.claimPendingAnswer(1, { toolUseId: 'toolu_A', optionNumber: 1, paneIndex: 1 })).not.toBeNull();
    });

    it('別の ID の質問は openedAt ごと置き換える', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content, toolUseId: 'toolu_A' }));
      monitor.recordSignal(makeSignal({ timestamp: T0 + 5, content, toolUseId: 'toolu_B' }));
      expect(monitor.getPendingSnapshot(1)).toMatchObject({ openedAt: T0 + 5, toolUseId: 'toolu_B' });
    });

    it('ID の無い合図（内容なしでも、内容つきでも）は ID のある質問を上書きも引き継ぎもせず、合図の時刻だけ進める', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content, toolUseId: 'toolu_A' }));
      const other = { ...content, questions: [{ ...content.questions[0], question: '別の質問?' }] };
      monitor.recordSignal(makeSignal({ timestamp: T0 + 60_000 }));
      monitor.recordSignal(makeSignal({ timestamp: T0 + 61_000, content: other }));
      expect(monitor.getPendingSnapshot(1)).toMatchObject({ openedAt: T0, toolUseId: 'toolu_A', content });
      expect(monitor.clearUnlessSignaledSince(1, T0 + 30_000)).toBe(false);
    });

    it('ID の無い質問に、あとから ID のある同じペインの質問が来たら、ID のある質問になる（openedAt は新しい）', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0 }));
      monitor.recordSignal(makeSignal({ timestamp: T0 + 5, content, toolUseId: 'toolu_A' }));
      expect(monitor.getPendingSnapshot(1)).toMatchObject({ openedAt: T0 + 5, toolUseId: 'toolu_A', content });
    });

    it('content なしシグナルは、別のペインの質問の openedAt も内容も引き継がない', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content }));
      monitor.recordSignal(makeSignal({ timestamp: T0 + 5, target: { windowId: 1, paneIndex: 2 } }));
      expect(monitor.getPendingSnapshot(1)).toMatchObject({ openedAt: T0 + 5, content: undefined });
    });

    it('ID の無い、内容のある別の質問は openedAt ごと置き換える', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content }));
      monitor.recordSignal(makeSignal({ timestamp: T0 + 9, content: { ...content, questions: [{ ...content.questions[0], question: '次は?' }] } }));
      expect(monitor.getPendingSnapshot(1)).toMatchObject({ openedAt: T0 + 9 });
    });

    it('content なしの後に content 付きが来たら内容で更新する', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0 }));
      monitor.recordSignal(makeSignal({ timestamp: T0, content }));
      expect(monitor.getPendingSnapshot(1)?.content).toEqual(content);
    });

    it('消えた窓の content は引き継がない', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content }));
      findById.mockReturnValue(undefined);
      monitor.recordSignal(makeSignal({ timestamp: T0 + 1 }));
      findById.mockReturnValue(makeWindow());
      expect(monitor.getPendingSnapshot(1)?.content).toBeUndefined();
    });

    it('content が無い理由を保持し、後から来た bare な通知では消さない', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, contentIssue: 'too_large' }));
      monitor.recordSignal(makeSignal({ timestamp: T0 + 60_000 }));
      expect(monitor.getPendingSnapshot(1)?.contentIssue).toBe('too_large');
    });

    it('新しい質問を名指すシグナルは、前の質問の content も理由も引き継がない', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content }));
      monitor.recordSignal(makeSignal({ timestamp: T0 + 1, contentIssue: 'invalid_shape' }));
      expect(monitor.getPendingSnapshot(1)?.content).toBeUndefined();
      expect(monitor.getPendingSnapshot(1)?.contentIssue).toBe('invalid_shape');
      monitor.recordSignal(makeSignal({ timestamp: T0 + 2, content }));
      expect(monitor.getPendingSnapshot(1)?.contentIssue).toBeUndefined();
    });

    it('1〜4 問・複数選択・多数の選択肢の content を、そのまま保持する（形の理由は ID があるときに出る）', () => {
      const big = {
        toolName: 'AskUserQuestion',
        questions: Array.from({ length: 4 }, (_, i) => ({
          question: `q${i}`, header: `h${i}`, multiSelect: i % 2 === 1,
          options: Array.from({ length: 12 }, (_, j) => ({ label: `o${j}`, description: `d${j}` })),
        })),
      };
      monitor.recordSignal(makeSignal({ timestamp: T0, content: big, toolUseId: 'toolu_A' }));
      expect(monitor.getPendingSnapshot(1)?.content).toEqual(big);
      expect(monitor.getPendingSnapshot(1)?.blocker).toBe('multiple_questions');
    });

    it('getPendingSnapshot の blocker: ID があり、1 問・単一選択・9 個以下・プレビューなしのときだけ null', () => {
      const single = (options: { label: string; hasPreview?: boolean }[], multiSelect = false) => ({ toolName: 'AskUserQuestion', questions: [{ question: 'q', multiSelect, options }] });
      const check = (c: ReturnType<typeof single>) => { monitor.recordSignal(makeSignal({ timestamp: T0, content: c, toolUseId: 'toolu_A' })); return monitor.getPendingSnapshot(1)?.blocker; };
      expect(check(single([{ label: 'a' }]))).toBeNull();
      expect(check(single(Array.from({ length: 9 }, () => ({ label: 'a' }))))).toBeNull();
      expect(check(single(Array.from({ length: 10 }, () => ({ label: 'a' }))))).toBe('option_count');
      expect(check(single([{ label: 'a' }], true))).toBe('multi_select');
      expect(check(single([{ label: 'a', hasPreview: true }]))).toBe('preview');
    });

    it('getPendingSnapshot の blocker: ID の無い質問は unidentified（形が答えられるものでも）', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content }));
      expect(monitor.getPendingSnapshot(1)?.blocker).toBe('unidentified');
    });
  });

  describe('claimPendingAnswer', () => {
    const content = {
      toolName: 'AskUserQuestion',
      questions: [{ question: 'どれ?', multiSelect: false, options: [{ label: 'はい' }, { label: 'いいえ' }] }],
    };
    /** makeSignal の既定ターゲット（paneIndex: 1）に対する、成立する claim。 */
    const claimFor = (toolUseId: string, optionNumber = 1) => ({ toolUseId, optionNumber, paneIndex: 1 });
    const ID = 'toolu_A';
    /** ID つきの質問を開く。 */
    const open = (timestamp = T0, c: typeof content = content, toolUseId = ID) => monitor.recordSignal(makeSignal({ timestamp, content: c, toolUseId }));

    it('content 付き pending を1回だけ消費できる', () => {
      open();
      expect(monitor.claimPendingAnswer(1, claimFor(ID))).not.toBeNull();
      expect(monitor.claimPendingAnswer(1, claimFor(ID))).toBeNull();
      expect(monitor.getPendingSnapshot(1) !== undefined).toBe(false);
    });

    it('content なしの pending は消費できない（数字キーを送る根拠が無い）', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0 }));
      expect(monitor.claimPendingAnswer(1, claimFor(ID))).toBeNull();
      expect(monitor.getPendingSnapshot(1) !== undefined).toBe(true);
    });

    it('ID の無い質問（古いフック）は、形が答えられるものでも消費できず、ID を名指す claim も通らない', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content }));
      expect(monitor.claimPendingAnswer(1, claimFor(ID))).toBeNull();
      expect(monitor.claimPendingAnswer(1, claimFor(''))).toBeNull();
      expect(monitor.getPendingSnapshot(1) !== undefined).toBe(true);
    });

    it('ID の無い合図が割り込んでも、ID のある質問への別の質問の claim にはならない（前の質問の ID の claim が新しい ID の質問に届かない）', () => {
      open();
      monitor.recordSignal(makeSignal({ timestamp: T0 + 1 }));
      open(T0 + 2, content, 'toolu_B');
      expect(monitor.claimPendingAnswer(1, claimFor(ID))).toBeNull();
      expect(monitor.claimPendingAnswer(1, claimFor('toolu_B'))).not.toBeNull();
    });

    it('pending が無ければ false', () => {
      expect(monitor.claimPendingAnswer(1, claimFor(ID))).toBeNull();
    });

    it('ID が一致しない claim は消費できず、pending も消さない', () => {
      open();
      expect(monitor.claimPendingAnswer(1, claimFor('toolu_other'))).toBeNull();
      expect(monitor.getPendingSnapshot(1) !== undefined).toBe(true);
      expect(monitor.getPendingSnapshot(1)?.content).toEqual(content);
    });

    it('質問が差し替わった後に、古い ID の claim が新しい質問を消費してしまわない', () => {
      open();
      const secondContent = {
        toolName: 'AskUserQuestion',
        questions: [{ question: '次は?', multiSelect: false, options: [{ label: 'A' }, { label: 'B' }] }],
      };
      open(T0 + 5_000, secondContent, 'toolu_B');

      expect(monitor.claimPendingAnswer(1, claimFor(ID))).toBeNull();
      expect(monitor.getPendingSnapshot(1)?.content).toEqual(secondContent);
      expect(monitor.claimPendingAnswer(1, claimFor('toolu_B'))).not.toBeNull();
    });

    it('シグナル元と違うペインへの送出は消費できず、pending も消さない', () => {
      open();
      expect(monitor.claimPendingAnswer(1, { toolUseId: ID, optionNumber: 1, paneIndex: 2 })).toBeNull();
      expect(monitor.getPendingSnapshot(1) !== undefined).toBe(true);
    });

    it.each([[0], [3], [1.5]])('選択肢の範囲外・非整数の番号 %p は消費できない', (optionNumber) => {
      open();
      expect(monitor.claimPendingAnswer(1, claimFor(ID, optionNumber))).toBeNull();
      expect(monitor.getPendingSnapshot(1) !== undefined).toBe(true);
    });

    it('multiSelect の質問は消費できない（数字キー1発では確定しない）', () => {
      open(T0, { toolName: 'AskUserQuestion', questions: [{ ...content.questions[0], multiSelect: true }] });
      expect(monitor.claimPendingAnswer(1, claimFor(ID))).toBeNull();
      expect(monitor.getPendingSnapshot(1) !== undefined).toBe(true);
    });

    it('質問が複数ある content は消費できない', () => {
      open(T0, { toolName: 'AskUserQuestion', questions: [content.questions[0], content.questions[0]] });
      expect(monitor.claimPendingAnswer(1, claimFor(ID))).toBeNull();
    });

    it('AskUserQuestion 以外の tool の content は消費できない', () => {
      open(T0, { ...content, toolName: 'SomeOtherTool' });
      expect(monitor.claimPendingAnswer(1, claimFor(ID))).toBeNull();
    });

    it('isAnswerClaimable は消費せずに同じ判定を返す', () => {
      open();
      expect(monitor.isAnswerClaimable(1, claimFor('toolu_other'))).toBe(false);
      expect(monitor.isAnswerClaimable(1, claimFor(ID))).toBe(true);
      expect(monitor.getPendingSnapshot(1) !== undefined).toBe(true);
    });

    it('送れなかったときは restore() で質問が元に戻り、同じ ID でもう一度消費できる', () => {
      findAll.mockReturnValue([makeWindow(), makeWindow({ id: 2, ownerType: 'task', taskId: 5 })]);
      findById.mockImplementation((id) => makeWindow({ id }));
      open();
      const ticket = monitor.claimPendingAnswer(1, claimFor(ID));
      expect(ticket).not.toBeNull();
      expect(monitor.getPendingSnapshot(1) !== undefined).toBe(false);
      ticket?.restore();
      expect(monitor.getPendingSnapshot(1)?.content).toEqual(content);
      expect(monitor.getPendingSnapshot(2) !== undefined).toBe(true);
      expect(monitor.claimPendingAnswer(1, claimFor(ID))).not.toBeNull();
    });

    it('restore() は、その間に開いた新しい質問を上書きしない', () => {
      open();
      const ticket = monitor.claimPendingAnswer(1, claimFor(ID));
      open(T0 + 9, content, 'toolu_B');
      ticket?.restore();
      expect(monitor.getPendingSnapshot(1)?.openedAt).toBe(T0 + 9);
    });

    it('同じ tmux ターゲットを指す兄弟ウィンドウ行もまとめて消費する', () => {
      findAll.mockReturnValue([makeWindow(), makeWindow({ id: 2, ownerType: 'task', taskId: 5 })]);
      findById.mockImplementation((id) => makeWindow({ id }));
      open();
      expect(monitor.claimPendingAnswer(1, claimFor(ID))).not.toBeNull();
      expect(monitor.getPendingSnapshot(2) !== undefined).toBe(false);
    });
  });

  describe('clearUnlessSignaledSince', () => {
    it('観測より前に開いた質問は閉じる', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0 }));
      expect(monitor.clearUnlessSignaledSince(1, T0 + 1)).toBe(true);
      expect(monitor.getPendingSnapshot(1)).toBeUndefined();
    });

    it('観測のあとに開いた質問は閉じない', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0 + 5 }));
      expect(monitor.clearUnlessSignaledSince(1, T0)).toBe(false);
      expect(monitor.getPendingSnapshot(1)).toBeDefined();
    });

    it('観測より前に開き、観測のあとに内容なしの合図で念押しされた質問は閉じない（再起動した新しい質問かもしれない）', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0 }));
      monitor.recordSignal(makeSignal({ timestamp: T0 + 10 }));
      expect(monitor.clearUnlessSignaledSince(1, T0 + 5)).toBe(false);
      expect(monitor.getPendingSnapshot(1)?.openedAt).toBe(T0);
    });

    it('質問が無ければ何もしない', () => {
      expect(monitor.clearUnlessSignaledSince(1, T0)).toBe(false);
    });
  });

  describe('picker seen (the PreToolUse hook fires before the picker is drawn)', () => {
    const content = { toolName: 'AskUserQuestion', questions: [{ question: 'q', multiSelect: false, options: [{ label: 'a' }] }] };
    const claim = { toolUseId: 'toolu_A', paneIndex: 1 };

    it('a question whose picker was never seen is not closed by a screen that is not the picker, and is not remembered as closed', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content, toolUseId: 'toolu_A' }));
      expect(monitor.closeIfPickerSeen(1, claim)).toBe('not_seen');
      expect(monitor.getPendingSnapshot(1)).toBeDefined();
      expect(monitor.getPendingSnapshot(1)?.toolUseId).toBe('toolu_A');
    });

    it('a question whose picker was seen is closed when the screen is no longer the picker', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content, toolUseId: 'toolu_A' }));
      expect(monitor.notePickerSeen(1, claim)).toBe(true);
      expect(monitor.closeIfPickerSeen(1, claim)).toBe('closed');
      expect(monitor.getPendingSnapshot(1)).toBeUndefined();
    });

    it('the unseen question can be closed after all once the picker was seen', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content, toolUseId: 'toolu_A' }));
      expect(monitor.closeIfPickerSeen(1, claim)).toBe('not_seen');
      monitor.notePickerSeen(1, claim);
      expect(monitor.closeIfPickerSeen(1, claim)).toBe('closed');
    });

    it('a reminder signal for the same question keeps what was seen, another question starts unseen', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content, toolUseId: 'toolu_A' }));
      monitor.notePickerSeen(1, claim);
      monitor.recordSignal(makeSignal({ timestamp: T0 + 1, content, toolUseId: 'toolu_A' }));
      expect(monitor.closeIfPickerSeen(1, claim)).toBe('closed');
      monitor.recordSignal(makeSignal({ timestamp: T0 + 2, content, toolUseId: 'toolu_A' }));
      monitor.recordSignal(makeSignal({ timestamp: T0 + 3, content, toolUseId: 'toolu_B' }));
      expect(monitor.closeIfPickerSeen(1, { toolUseId: 'toolu_B', paneIndex: 1 })).toBe('not_seen');
    });

    it('a question taken up from the transcript was found on screen, so it counts as seen', () => {
      monitor.recordRecoveredQuestion(1, { toolUseId: 'toolu_A', content, paneIndex: 1 }, T0);
      expect(monitor.closeIfPickerSeen(1, claim)).toBe('closed');
    });

    it('another question (ID) or another pane is left alone', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0 + 3, content, toolUseId: 'toolu_B' }));
      expect(monitor.notePickerSeen(1, claim)).toBe(false);
      expect(monitor.closeIfPickerSeen(1, claim)).toBe('not_current');
      expect(monitor.closeIfPickerSeen(1, { toolUseId: 'toolu_B', paneIndex: 2 })).toBe('not_current');
      expect(monitor.getPendingSnapshot(1)).toBeDefined();
    });
  });

  describe('applyScreenProbe (a look at the screen with no answer being sent)', () => {
    const content = { toolName: 'AskUserQuestion', questions: [{ question: 'q', multiSelect: false, options: [{ label: 'a' }] }] };
    const open = () => monitor.recordSignal(makeSignal({ timestamp: T0, content, toolUseId: 'toolu_A' }));

    it('shown: the picker has been seen, so a later "no picker" closes the question', () => {
      open();
      expect(monitor.applyScreenProbe(1, 'toolu_A', 'shown', T0 + 1000)).toBe(false);
      expect(monitor.applyScreenProbe(1, 'toolu_A', 'gone', T0 + 2000)).toBe(true);
      expect(monitor.getPendingSnapshot(1)).toBeUndefined();
    });

    it('gone: a question whose picker was never seen is never closed by time; after UNSEEN_PICKER_GRACE_MS the card only stops offering the chat answer, and the picker showing brings it back', () => {
      open();
      expect(monitor.applyScreenProbe(1, 'toolu_A', 'gone', T0 + UNSEEN_PICKER_GRACE_MS - 1)).toBe(false);
      expect(monitor.getPendingSnapshot(1)?.blocker).toBeNull();
      expect(monitor.applyScreenProbe(1, 'toolu_A', 'gone', T0 + UNSEEN_PICKER_GRACE_MS)).toBe(false);
      expect(monitor.applyScreenProbe(1, 'toolu_A', 'gone', T0 + 100 * UNSEEN_PICKER_GRACE_MS)).toBe(false);
      expect(monitor.getPendingSnapshot(1)?.blocker).toBe('picker_unseen');
      expect(monitor.isAnswerClaimable(1, { toolUseId: 'toolu_A', optionNumber: 1, paneIndex: 1 })).toBe(false);
      expect(monitor.applyScreenProbe(1, 'toolu_A', 'shown', T0 + 101 * UNSEEN_PICKER_GRACE_MS)).toBe(false);
      expect(monitor.getPendingSnapshot(1)?.blocker).toBeNull();
    });

    it('ended: every pane is a bare shell, so the question closes even though its picker was never seen', () => {
      open();
      expect(monitor.applyScreenProbe(1, 'toolu_A', 'ended', T0 + 1)).toBe(true);
      expect(monitor.getPendingSnapshot(1)).toBeUndefined();
    });

    it('unknown changes nothing, however long and whether or not the picker was seen', () => {
      open();
      monitor.applyScreenProbe(1, 'toolu_A', 'shown', T0 + 1);
      expect(monitor.applyScreenProbe(1, 'toolu_A', 'unknown', T0 + 10 * UNSEEN_PICKER_GRACE_MS)).toBe(false);
      expect(monitor.getPendingSnapshot(1)).toBeDefined();
    });

    it('leaves another question (ID) alone, and a question closed this way is remembered as closed', () => {
      open();
      expect(monitor.applyScreenProbe(1, 'toolu_OTHER', 'gone', T0 + 10 * UNSEEN_PICKER_GRACE_MS)).toBe(false);
      expect(monitor.getPendingSnapshot(1)).toBeDefined();
      monitor.applyScreenProbe(1, 'toolu_A', 'ended', T0 + 10 * UNSEEN_PICKER_GRACE_MS);
      expect(monitor.recordRecoveredQuestion(1, { toolUseId: 'toolu_A', content, paneIndex: 1 }, T0 + 20 * UNSEEN_PICKER_GRACE_MS)).toBe(false);
    });

    it('does nothing for a window with no question', () => {
      expect(monitor.applyScreenProbe(1, 'toolu_A', 'gone', T0)).toBe(false);
    });
  });

  describe('closeQuestion (the transcript answered it)', () => {
    const content = { toolName: 'AskUserQuestion', questions: [{ question: 'q', multiSelect: false, options: [{ label: 'a' }] }] };

    it('その ID の質問を閉じる', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content, toolUseId: 'toolu_A' }));
      expect(monitor.closeQuestion(1, 'toolu_A')).toBe(true);
      expect(monitor.getPendingSnapshot(1)).toBeUndefined();
    });

    it('別の ID の質問と、ID の無い質問は閉じない', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content, toolUseId: 'toolu_B' }));
      expect(monitor.closeQuestion(1, 'toolu_A')).toBe(false);
      monitor.recordSignal(makeSignal({ timestamp: T0 + 1, content, target: { windowId: 1, paneIndex: 2 } }));
      expect(monitor.closeQuestion(1, 'toolu_A')).toBe(false);
      expect(monitor.getPendingSnapshot(1)).toBeDefined();
    });
  });

  describe('recordRecoveredQuestion (read back from the transcript)', () => {
    const content = { toolName: 'AskUserQuestion', questions: [{ question: 'q', multiSelect: false, options: [{ label: 'a' }, { label: 'b' }] }] };

    it('ペインが分かっていれば、答えられる質問として記録する', () => {
      expect(monitor.recordRecoveredQuestion(1, { toolUseId: 'toolu_A', content, paneIndex: 1 }, T0)).toBe(true);
      expect(monitor.getPendingSnapshot(1)).toMatchObject({ toolUseId: 'toolu_A', content, openedAt: T0, blocker: null });
      expect(monitor.claimPendingAnswer(1, { toolUseId: 'toolu_A', optionNumber: 2, paneIndex: 1 })).not.toBeNull();
    });

    it('ペインが分からなければ表示だけで、答えさせない（pane_unknown）', () => {
      monitor.recordRecoveredQuestion(1, { toolUseId: 'toolu_A', content, paneIndex: null }, T0);
      expect(monitor.getPendingSnapshot(1)?.blocker).toBe('pane_unknown');
      expect(monitor.claimPendingAnswer(1, { toolUseId: 'toolu_A', optionNumber: 1, paneIndex: 1 })).toBeNull();
    });

    it('同じ ID の合図が来ると、ペイン不明の質問にペインが入って答えられるようになる', () => {
      monitor.recordRecoveredQuestion(1, { toolUseId: 'toolu_A', content, paneIndex: null }, T0);
      monitor.recordSignal(makeSignal({ timestamp: T0 + 5, content, toolUseId: 'toolu_A' }));
      expect(monitor.getPendingSnapshot(1)).toMatchObject({ openedAt: T0, blocker: null });
    });

    it('ペイン不明の質問は、窓のどのペインの進行でも閉じる', () => {
      monitor.recordRecoveredQuestion(1, { toolUseId: 'toolu_A', content, paneIndex: null }, T0);
      expect(monitor.releaseOnAgentProgress({ serverName: 'local', target: { windowId: 1, paneIndex: 2 } })).toBe(1);
      expect(monitor.getPendingSnapshot(1)).toBeUndefined();
    });

    it('ID の無いバナーだけの状態は、ID と内容と、復元で得たペインを得る（バナーのペインは引き継がない）', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0 - 100, target: { windowId: 1, paneIndex: 2 } }));
      monitor.recordRecoveredQuestion(1, { toolUseId: 'toolu_A', content, paneIndex: 3 }, T0);
      expect(monitor.getPendingSnapshot(1)).toMatchObject({ toolUseId: 'toolu_A', blocker: null, openedAt: T0 - 100 });
      expect(monitor.claimPendingAnswer(1, { toolUseId: 'toolu_A', optionNumber: 1, paneIndex: 2 })).toBeNull();
      expect(monitor.claimPendingAnswer(1, { toolUseId: 'toolu_A', optionNumber: 1, paneIndex: 3 })).not.toBeNull();
    });

    it('複数ペインの窓（復元のペインが null）では、ID の無い合図のペインがあっても答えさせない', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0 - 100, target: { windowId: 1, paneIndex: 2 } }));
      monitor.recordRecoveredQuestion(1, { toolUseId: 'toolu_A', content, paneIndex: null }, T0);
      expect(monitor.getPendingSnapshot(1)?.blocker).toBe('pane_unknown');
      expect(monitor.claimPendingAnswer(1, { toolUseId: 'toolu_A', optionNumber: 1, paneIndex: 2 })).toBeNull();
    });

    it('すでに ID のある質問があれば何もしない', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content, toolUseId: 'toolu_A' }));
      expect(monitor.recordRecoveredQuestion(1, { toolUseId: 'toolu_B', content, paneIndex: 1 }, T0 + 9)).toBe(false);
      expect(monitor.getPendingSnapshot(1)?.toolUseId).toBe('toolu_A');
    });

    it('閉じた質問（回答済み・進行で閉じた）は、会話ファイルがまだ開いていると言っても拾い直さない', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content, toolUseId: 'toolu_A' }));
      monitor.clear(1);
      expect(monitor.recordRecoveredQuestion(1, { toolUseId: 'toolu_A', content, paneIndex: 1 }, T0 + 9)).toBe(false);
      expect(monitor.getPendingSnapshot(1)).toBeUndefined();
    });

    it('チャットから答えた質問も拾い直さない', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content, toolUseId: 'toolu_A' }));
      monitor.claimPendingAnswer(1, { toolUseId: 'toolu_A', optionNumber: 1, paneIndex: 1 });
      expect(monitor.recordRecoveredQuestion(1, { toolUseId: 'toolu_A', content, paneIndex: 1 }, T0 + 9)).toBe(false);
    });
  });
});
