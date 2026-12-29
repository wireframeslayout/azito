import { describe, it, expect, vi, beforeEach } from 'vitest';
import { InteractionMonitor, UNREADABLE_LOOKS_LIMIT, type InteractionSignal, type PendingAnswerClaim } from './InteractionMonitor';
import type { PickerScreen } from './pickerScreen';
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
    messagingEnabled: false,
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

/** A picker as the pane showed it (what the monitor keeps from a look at the screen). */
function pickerOf(overrides: Partial<PickerScreen> = {}): PickerScreen {
  return {
    header: 'h',
    question: 'どれ?',
    options: [{ number: 1, label: 'はい', description: null }, { number: 2, label: 'いいえ', description: null }],
    shape: 'single_select',
    fingerprint: 'a'.repeat(64),
    ...overrides,
  };
}

describe('InteractionMonitor', () => {
  let findAll: ReturnType<typeof vi.fn<() => Window[]>>;
  let findById: ReturnType<typeof vi.fn<(id: number) => Window | undefined>>;
  let monitor: InteractionMonitor;
  /** The generation of the question the window holds now (what a look at the screen carries back). */
  const generationOf = (): number => {
    const snapshot = monitor.getPendingSnapshot(1);
    if (!snapshot) throw new Error('no question is open');
    return snapshot.generation;
  };
  /** Claims the question the window holds now (the caller checked its screen just before); a window with none is claimed with a generation that matches nothing. */
  const claimNow = (windowId: number, claim: PendingAnswerClaim) => monitor.claimPendingAnswer(windowId, claim, monitor.getPendingSnapshot(windowId)?.generation ?? -1);
  const observedNow = (paneIndex = 1): { generation: number; paneIndex: number } => ({ generation: generationOf(), paneIndex });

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

  it('tells a question a hook named from a bare signal, which an idle Claude Code sends too', () => {
    monitor.recordSignal(makeSignal({ timestamp: T0 }));
    expect(monitor.getPendingSnapshot(1)).toBeDefined();
    expect(monitor.hasNamedQuestion(1)).toBe(false);

    monitor.recordSignal(makeSignal({ timestamp: T0 + 1, toolUseId: 'toolu_1' }));
    expect(monitor.hasNamedQuestion(1)).toBe(true);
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
      expect(claimNow(1, { toolUseId: 'toolu_A', optionNumber: 1, paneIndex: 1 })).not.toBeNull();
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

    describe('getPendingSnapshot の blocker（答えられるかは、画面から読んだピッカーと、ハブが持つ内容の否認で決まる）', () => {
      const open = (c: typeof content = content, toolUseId = 'toolu_A') => monitor.recordSignal(makeSignal({ timestamp: T0, content: c, toolUseId }));
      const show = (screen: PickerScreen) => monitor.applyScreenProbe(1, generationOf(), { kind: 'shown', screen });

      it('画面のピッカーをまだ読めていなければ screen_unreadable（端末への誘導）、読めて単一選択ならば null', () => {
        open();
        expect(monitor.getPendingSnapshot(1)).toMatchObject({ blocker: 'screen_unreadable', screen: null });
        show(pickerOf());
        expect(monitor.getPendingSnapshot(1)).toMatchObject({ blocker: null, screen: pickerOf() });
      });

      it('カーソルが自由入力の行にあるピッカーは端末への誘導（cursor_on_free_input）で、答えとして受け付けない。選択肢の行に戻れば答えられる', () => {
        open();
        show(pickerOf({ shape: 'cursor_on_added_item' }));
        expect(monitor.getPendingSnapshot(1)).toMatchObject({ blocker: 'cursor_on_free_input' });
        expect(monitor.isAnswerClaimable(1, { toolUseId: 'toolu_A', optionNumber: 1, paneIndex: 1 })).toBe(false);
        show(pickerOf());
        expect(monitor.isAnswerClaimable(1, { toolUseId: 'toolu_A', optionNumber: 1, paneIndex: 1 })).toBe(true);
      });

      it('ID の無い質問も、画面のピッカーを読めれば答えられる（内容が無くても）', () => {
        monitor.recordSignal(makeSignal({ timestamp: T0 }));
        show(pickerOf());
        expect(monitor.getPendingSnapshot(1)).toMatchObject({ toolUseId: undefined, content: undefined, blocker: null });
      });

      it('画面の形が複数の質問・複数選択・形を確かめられないものなら答えさせず、選択肢が 10 個以上でも答えさせない', () => {
        open();
        const blockerFor = (screen: PickerScreen) => { show(screen); return monitor.getPendingSnapshot(1)?.blocker; };
        expect(blockerFor(pickerOf({ shape: 'multiple_questions' }))).toBe('multiple_questions');
        expect(blockerFor(pickerOf({ shape: 'multi_select' }))).toBe('multi_select');
        expect(blockerFor(pickerOf({ shape: 'unrecognized' }))).toBe('screen_unreadable');
        const options = Array.from({ length: 10 }, (_, index) => ({ number: index + 1, label: `o${index}`, description: null }));
        expect(blockerFor(pickerOf({ options }))).toBe('option_count');
        expect(blockerFor(pickerOf({ options: options.slice(0, 9) }))).toBeNull();
      });

      it('ハブが持つ内容が、複数の質問・複数選択・プレビューつき・別のツールだと言うなら、画面が単一選択でも答えさせない', () => {
        const single = (extra: Record<string, unknown> = {}, toolName = 'AskUserQuestion') => ({ toolName, questions: [{ question: 'q', multiSelect: false, options: [{ label: 'a' }], ...extra }] });
        const blockerFor = (c: ReturnType<typeof single>) => { open(c); show(pickerOf()); return monitor.getPendingSnapshot(1)?.blocker; };
        expect(blockerFor(single())).toBeNull();
        expect(blockerFor(single({ multiSelect: true }))).toBe('multi_select');
        expect(blockerFor(single({ options: [{ label: 'a', hasPreview: true }] }))).toBe('preview');
        expect(blockerFor(single({}, 'Other'))).toBe('not_ask_user_question');
        expect(blockerFor({ toolName: 'AskUserQuestion', questions: [single().questions[0], single().questions[0]] })).toBe('multiple_questions');
      });

      it('ペインが分からない質問は pane_unknown（画面を読めていても）', () => {
        monitor.recordRecoveredQuestion(1, { toolUseId: 'toolu_A', screen: pickerOf(), paneIndex: null }, T0);
        expect(monitor.getPendingSnapshot(1)?.blocker).toBe('pane_unknown');
      });

      it('新しい質問に替わると、前の質問のピッカーは引き継がない', () => {
        open();
        show(pickerOf());
        open(content, 'toolu_B');
        expect(monitor.getPendingSnapshot(1)).toMatchObject({ toolUseId: 'toolu_B', screen: null });
      });

      it('同じ質問への念押しの合図は、読んだピッカーを保つ', () => {
        open();
        show(pickerOf());
        open();
        expect(monitor.getPendingSnapshot(1)?.screen).toEqual(pickerOf());
      });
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
      expect(claimNow(1, claimFor(ID))).not.toBeNull();
      expect(claimNow(1, claimFor(ID))).toBeNull();
      expect(monitor.getPendingSnapshot(1) !== undefined).toBe(false);
    });

    it('画面のピッカーをまだ読めていない質問も消費できる（どのピッカーに送るかは、送る直前の画面の指紋の確認が決める）。形が答えられないと画面で分かっていれば消費できない', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0 }));
      expect(monitor.isAnswerClaimable(1, { optionNumber: 1, paneIndex: 1 })).toBe(true);
      monitor.applyScreenProbe(1, generationOf(), { kind: 'shown', screen: pickerOf({ shape: 'multi_select' }) });
      expect(claimNow(1, { optionNumber: 1, paneIndex: 1 })).toBeNull();
      expect(monitor.getPendingSnapshot(1) !== undefined).toBe(true);
    });

    it('ID の無い質問（古いフック）は ID なしの claim で答えられ、ID を名指す claim は通らない。ID のある質問に ID なしの claim は通らない', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content }));
      expect(claimNow(1, claimFor(ID))).toBeNull();
      expect(claimNow(1, claimFor(''))).toBeNull();
      expect(claimNow(1, { optionNumber: 1, paneIndex: 1 })).not.toBeNull();
      open();
      expect(claimNow(1, { optionNumber: 1, paneIndex: 1 })).toBeNull();
      expect(monitor.getPendingSnapshot(1) !== undefined).toBe(true);
    });

    it('ID の無い合図が割り込んでも、ID のある質問への別の質問の claim にはならない（前の質問の ID の claim が新しい ID の質問に届かない）', () => {
      open();
      monitor.recordSignal(makeSignal({ timestamp: T0 + 1 }));
      open(T0 + 2, content, 'toolu_B');
      expect(claimNow(1, claimFor(ID))).toBeNull();
      expect(claimNow(1, claimFor('toolu_B'))).not.toBeNull();
    });

    it('pending が無ければ false', () => {
      expect(claimNow(1, claimFor(ID))).toBeNull();
    });

    it('ID が一致しない claim は消費できず、pending も消さない', () => {
      open();
      expect(claimNow(1, claimFor('toolu_other'))).toBeNull();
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

      expect(claimNow(1, claimFor(ID))).toBeNull();
      expect(monitor.getPendingSnapshot(1)?.content).toEqual(secondContent);
      expect(claimNow(1, claimFor('toolu_B'))).not.toBeNull();
    });

    it('シグナル元と違うペインへの送出は消費できず、pending も消さない', () => {
      open();
      expect(claimNow(1, { toolUseId: ID, optionNumber: 1, paneIndex: 2 })).toBeNull();
      expect(monitor.getPendingSnapshot(1) !== undefined).toBe(true);
    });

    it.each([[0], [10], [1.5]])('数字キー（1〜9）でない・非整数の番号 %p は消費できない', (optionNumber) => {
      open();
      expect(claimNow(1, claimFor(ID, optionNumber))).toBeNull();
      expect(monitor.getPendingSnapshot(1) !== undefined).toBe(true);
    });

    it('multiSelect の質問は消費できない（数字キー1発では確定しない）', () => {
      open(T0, { toolName: 'AskUserQuestion', questions: [{ ...content.questions[0], multiSelect: true }] });
      expect(claimNow(1, claimFor(ID))).toBeNull();
      expect(monitor.getPendingSnapshot(1) !== undefined).toBe(true);
    });

    it('質問が複数ある content は消費できない', () => {
      open(T0, { toolName: 'AskUserQuestion', questions: [content.questions[0], content.questions[0]] });
      expect(claimNow(1, claimFor(ID))).toBeNull();
    });

    it('AskUserQuestion 以外の tool の content は消費できない', () => {
      open(T0, { ...content, toolName: 'SomeOtherTool' });
      expect(claimNow(1, claimFor(ID))).toBeNull();
    });

    it('確認を始めたときの世代と違う質問は、ID が無い同士でも消費しない（確認の間に別の質問が開いた）', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0 }));
      const checked = generationOf();
      monitor.clear(1);
      monitor.recordSignal(makeSignal({ timestamp: T0 + 5 }));
      expect(generationOf()).not.toBe(checked);
      expect(monitor.claimPendingAnswer(1, { optionNumber: 1, paneIndex: 1 }, checked)).toBeNull();
      expect(monitor.getPendingSnapshot(1)?.openedAt).toBe(T0 + 5);
      expect(monitor.claimPendingAnswer(1, { optionNumber: 1, paneIndex: 1 }, generationOf())).not.toBeNull();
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
      const ticket = claimNow(1, claimFor(ID));
      expect(ticket).not.toBeNull();
      expect(monitor.getPendingSnapshot(1) !== undefined).toBe(false);
      ticket?.restore();
      expect(monitor.getPendingSnapshot(1)?.content).toEqual(content);
      expect(monitor.getPendingSnapshot(2) !== undefined).toBe(true);
      expect(claimNow(1, claimFor(ID))).not.toBeNull();
    });

    it('restore() は、その間に開いた新しい質問を上書きしない', () => {
      open();
      const ticket = claimNow(1, claimFor(ID));
      open(T0 + 9, content, 'toolu_B');
      ticket?.restore();
      expect(monitor.getPendingSnapshot(1)?.openedAt).toBe(T0 + 9);
    });

    it('同じ tmux ターゲットを指す兄弟ウィンドウ行もまとめて消費する', () => {
      findAll.mockReturnValue([makeWindow(), makeWindow({ id: 2, ownerType: 'task', taskId: 5 })]);
      findById.mockImplementation((id) => makeWindow({ id }));
      open();
      expect(claimNow(1, claimFor(ID))).not.toBeNull();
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

    it('a question whose picker was never seen is not closed by a screen that is not the picker, and is not remembered as closed', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content, toolUseId: 'toolu_A' }));
      expect(monitor.closeIfPickerSeen(1, observedNow())).toBe('not_seen');
      expect(monitor.getPendingSnapshot(1)).toBeDefined();
      expect(monitor.getPendingSnapshot(1)?.toolUseId).toBe('toolu_A');
    });

    it('a question whose picker was seen is closed when the screen is no longer the picker', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content, toolUseId: 'toolu_A' }));
      expect(monitor.notePickerSeen(1, observedNow())).toBe(true);
      expect(monitor.closeIfPickerSeen(1, observedNow())).toBe('closed');
      expect(monitor.getPendingSnapshot(1)).toBeUndefined();
    });

    it('the unseen question can be closed after all once the picker was seen', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content, toolUseId: 'toolu_A' }));
      expect(monitor.closeIfPickerSeen(1, observedNow())).toBe('not_seen');
      monitor.notePickerSeen(1, observedNow());
      expect(monitor.closeIfPickerSeen(1, observedNow())).toBe('closed');
    });

    it('a reminder signal for the same question keeps what was seen, another question starts unseen', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content, toolUseId: 'toolu_A' }));
      monitor.notePickerSeen(1, observedNow());
      monitor.recordSignal(makeSignal({ timestamp: T0 + 1, content, toolUseId: 'toolu_A' }));
      expect(monitor.closeIfPickerSeen(1, observedNow())).toBe('closed');
      monitor.recordSignal(makeSignal({ timestamp: T0 + 2, content, toolUseId: 'toolu_A' }));
      monitor.recordSignal(makeSignal({ timestamp: T0 + 3, content, toolUseId: 'toolu_B' }));
      expect(monitor.closeIfPickerSeen(1, observedNow())).toBe('not_seen');
    });

    it('a question taken up from the transcript was found on screen, so it counts as seen', () => {
      monitor.recordRecoveredQuestion(1, { toolUseId: 'toolu_A', content, screen: pickerOf(), paneIndex: 1 }, T0);
      expect(monitor.closeIfPickerSeen(1, observedNow())).toBe('closed');
    });

    it('another question (ID) or another pane is left alone', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content, toolUseId: 'toolu_A' }));
      const observedA = observedNow();
      monitor.recordSignal(makeSignal({ timestamp: T0 + 3, content, toolUseId: 'toolu_B' }));
      expect(monitor.notePickerSeen(1, observedA)).toBe(false);
      expect(monitor.closeIfPickerSeen(1, observedA)).toBe('not_current');
      expect(monitor.closeIfPickerSeen(1, observedNow(2))).toBe('not_current');
      expect(monitor.getPendingSnapshot(1)).toBeDefined();
    });

    it('a question without an ID that follows another one without an ID is another question: what was observed for the first is left alone', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content }));
      const observedFirst = observedNow();
      monitor.recordSignal(makeSignal({ timestamp: T0 + 3, content: { ...content, questions: [{ ...content.questions[0], question: 'next' }] } }));
      expect(monitor.notePickerSeen(1, observedFirst)).toBe(false);
      expect(monitor.closeIfPickerSeen(1, observedFirst)).toBe('not_current');
      expect(monitor.getPendingSnapshot(1)).toBeDefined();
    });
  });

  describe('applyScreenProbe (a look at the screen with no answer being sent)', () => {
    const content = { toolName: 'AskUserQuestion', questions: [{ question: 'q', multiSelect: false, options: [{ label: 'a' }] }] };
    const open = () => monitor.recordSignal(makeSignal({ timestamp: T0, content, toolUseId: 'toolu_A' }));

    it('shown: the picker read becomes the one the card shows, and has been seen, so a later "no picker" closes the question', () => {
      open();
      expect(monitor.applyScreenProbe(1, generationOf(), { kind: 'shown', screen: pickerOf() })).toBe(false);
      expect(monitor.getPendingSnapshot(1)).toMatchObject({ screen: pickerOf(), blocker: null });
      expect(monitor.applyScreenProbe(1, generationOf(), { kind: 'gone' })).toBe(true);
      expect(monitor.getPendingSnapshot(1)).toBeUndefined();
    });

    it('a look that started for a question without an ID does not close or change the next question without an ID that opened while it was under way', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content }));
      const lookedAt = generationOf();
      monitor.recordSignal(makeSignal({ timestamp: T0 + 5, content: { ...content, questions: [{ ...content.questions[0], question: 'next' }] } }));
      expect(monitor.applyScreenProbe(1, lookedAt, { kind: 'ended' })).toBe(false);
      expect(monitor.applyScreenProbe(1, lookedAt, { kind: 'shown', screen: pickerOf() })).toBe(false);
      expect(monitor.getPendingSnapshot(1)).toMatchObject({ screen: null, content: { questions: [{ question: 'next' }] } });
      expect(monitor.applyScreenProbe(1, generationOf(), { kind: 'ended' })).toBe(true);
    });

    it('the same question refreshed by a signal keeps its generation; a recovered one is a new generation', () => {
      open();
      const first = generationOf();
      monitor.recordSignal(makeSignal({ timestamp: T0 + 1, content, toolUseId: 'toolu_A' }));
      expect(generationOf()).toBe(first);
      monitor.recordSignal(makeSignal({ timestamp: T0 + 2, content, toolUseId: 'toolu_B' }));
      expect(generationOf()).toBeGreaterThan(first);
    });

    it('shown again replaces the picker with the one read last (another width, another text)', () => {
      open();
      monitor.applyScreenProbe(1, generationOf(), { kind: 'shown', screen: pickerOf() });
      monitor.applyScreenProbe(1, generationOf(), { kind: 'shown', screen: pickerOf({ fingerprint: 'b'.repeat(64) }) });
      expect(monitor.getPendingSnapshot(1)?.screen?.fingerprint).toBe('b'.repeat(64));
    });

    it('gone: a question whose picker was never seen is never closed, however long it takes (time alone never closes a question)', () => {
      open();
      for (let look = 0; look < 1000; look += 1) expect(monitor.applyScreenProbe(1, generationOf(), { kind: 'gone' })).toBe(false);
      expect(monitor.getPendingSnapshot(1)).toMatchObject({ screen: null, blocker: 'screen_unreadable' });
      expect(monitor.applyScreenProbe(1, generationOf(), { kind: 'shown', screen: pickerOf() })).toBe(false);
      expect(monitor.getPendingSnapshot(1)?.blocker).toBeNull();
    });

    it('ended: every pane is a bare shell, so the question closes even though its picker was never seen', () => {
      open();
      expect(monitor.applyScreenProbe(1, generationOf(), { kind: 'ended' })).toBe(true);
      expect(monitor.getPendingSnapshot(1)).toBeUndefined();
    });

    it.each([['unreadable'], ['unknown']] as const)('%s closes nothing; only UNREADABLE_LOOKS_LIMIT of them in a row drop the picker read last, and a read picker starts the count again', (kind) => {
      open();
      monitor.applyScreenProbe(1, generationOf(), { kind: 'shown', screen: pickerOf() });
      for (let look = 1; look < UNREADABLE_LOOKS_LIMIT; look += 1) {
        expect(monitor.applyScreenProbe(1, generationOf(), { kind })).toBe(false);
        expect(monitor.getPendingSnapshot(1)?.blocker).toBeNull();
      }
      monitor.applyScreenProbe(1, generationOf(), { kind: 'shown', screen: pickerOf() });
      for (let look = 1; look < UNREADABLE_LOOKS_LIMIT; look += 1) monitor.applyScreenProbe(1, generationOf(), { kind });
      expect(monitor.getPendingSnapshot(1)?.blocker).toBeNull();
      expect(monitor.applyScreenProbe(1, generationOf(), { kind })).toBe(false);
      expect(monitor.getPendingSnapshot(1)).toMatchObject({ screen: null, blocker: 'screen_unreadable' });
      expect(monitor.applyScreenProbe(1, generationOf(), { kind: 'gone' })).toBe(true);
    });

    it('works for a question that has no ID (a signal of an older hook), and leaves another generation alone', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0 }));
      expect(monitor.applyScreenProbe(1, generationOf() + 1, { kind: 'shown', screen: pickerOf() })).toBe(false);
      expect(monitor.getPendingSnapshot(1)?.screen).toBeNull();
      monitor.applyScreenProbe(1, generationOf(), { kind: 'shown', screen: pickerOf() });
      expect(monitor.getPendingSnapshot(1)?.screen).toEqual(pickerOf());
      expect(monitor.applyScreenProbe(1, generationOf(), { kind: 'gone' })).toBe(true);
    });

    it('a question closed this way is remembered as closed', () => {
      open();
      monitor.applyScreenProbe(1, generationOf(), { kind: 'ended' });
      expect(monitor.recordRecoveredQuestion(1, { toolUseId: 'toolu_A', content, screen: pickerOf(), paneIndex: 1 }, T0 + 20)).toBe(false);
    });

    it('does nothing for a window with no question', () => {
      expect(monitor.applyScreenProbe(1, 1, { kind: 'gone' })).toBe(false);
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
      expect(monitor.recordRecoveredQuestion(1, { toolUseId: 'toolu_A', content, screen: pickerOf(), paneIndex: 1 }, T0)).toBe(true);
      expect(monitor.getPendingSnapshot(1)).toMatchObject({ toolUseId: 'toolu_A', content, openedAt: T0, blocker: null });
      expect(claimNow(1, { toolUseId: 'toolu_A', optionNumber: 2, paneIndex: 1 })).not.toBeNull();
    });

    it('ペインが分からなければ表示だけで、答えさせない（pane_unknown）', () => {
      monitor.recordRecoveredQuestion(1, { toolUseId: 'toolu_A', content, screen: pickerOf(), paneIndex: null }, T0);
      expect(monitor.getPendingSnapshot(1)?.blocker).toBe('pane_unknown');
      expect(claimNow(1, { toolUseId: 'toolu_A', optionNumber: 1, paneIndex: 1 })).toBeNull();
    });

    it('同じ ID の合図が来ると、ペイン不明の質問にペインが入って答えられるようになる', () => {
      monitor.recordRecoveredQuestion(1, { toolUseId: 'toolu_A', content, screen: pickerOf(), paneIndex: null }, T0);
      monitor.recordSignal(makeSignal({ timestamp: T0 + 5, content, toolUseId: 'toolu_A' }));
      expect(monitor.getPendingSnapshot(1)).toMatchObject({ openedAt: T0, blocker: null });
    });

    it('ペイン不明の質問は、窓のどのペインの進行でも閉じる', () => {
      monitor.recordRecoveredQuestion(1, { toolUseId: 'toolu_A', content, screen: pickerOf(), paneIndex: null }, T0);
      expect(monitor.releaseOnAgentProgress({ serverName: 'local', target: { windowId: 1, paneIndex: 2 } })).toBe(1);
      expect(monitor.getPendingSnapshot(1)).toBeUndefined();
    });

    it('ID の無いバナーだけの状態は、ID と内容と、復元で得たペインを得る（バナーのペインは引き継がない）', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0 - 100, target: { windowId: 1, paneIndex: 2 } }));
      monitor.recordRecoveredQuestion(1, { toolUseId: 'toolu_A', content, screen: pickerOf(), paneIndex: 3 }, T0);
      expect(monitor.getPendingSnapshot(1)).toMatchObject({ toolUseId: 'toolu_A', blocker: null, openedAt: T0 - 100 });
      expect(claimNow(1, { toolUseId: 'toolu_A', optionNumber: 1, paneIndex: 2 })).toBeNull();
      expect(claimNow(1, { toolUseId: 'toolu_A', optionNumber: 1, paneIndex: 3 })).not.toBeNull();
    });

    it('複数ペインの窓（復元のペインが null）では、ID の無い合図のペインがあっても答えさせない', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0 - 100, target: { windowId: 1, paneIndex: 2 } }));
      monitor.recordRecoveredQuestion(1, { toolUseId: 'toolu_A', content, screen: pickerOf(), paneIndex: null }, T0);
      expect(monitor.getPendingSnapshot(1)?.blocker).toBe('pane_unknown');
      expect(claimNow(1, { toolUseId: 'toolu_A', optionNumber: 1, paneIndex: 2 })).toBeNull();
    });

    it('すでに ID のある質問があれば何もしない', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content, toolUseId: 'toolu_A' }));
      expect(monitor.recordRecoveredQuestion(1, { toolUseId: 'toolu_B', content, screen: pickerOf(), paneIndex: 1 }, T0 + 9)).toBe(false);
      expect(monitor.getPendingSnapshot(1)?.toolUseId).toBe('toolu_A');
    });

    it('閉じた質問（回答済み・進行で閉じた）は、会話ファイルがまだ開いていると言っても拾い直さない', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content, toolUseId: 'toolu_A' }));
      monitor.clear(1);
      expect(monitor.recordRecoveredQuestion(1, { toolUseId: 'toolu_A', content, screen: pickerOf(), paneIndex: 1 }, T0 + 9)).toBe(false);
      expect(monitor.getPendingSnapshot(1)).toBeUndefined();
    });

    it('チャットから答えた質問も拾い直さない', () => {
      monitor.recordSignal(makeSignal({ timestamp: T0, content, toolUseId: 'toolu_A' }));
      claimNow(1, { toolUseId: 'toolu_A', optionNumber: 1, paneIndex: 1 });
      expect(monitor.recordRecoveredQuestion(1, { toolUseId: 'toolu_A', content, screen: pickerOf(), paneIndex: 1 }, T0 + 9)).toBe(false);
    });
  });
});
