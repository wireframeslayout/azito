import { type PaneHandle, muxKindOfPaneHandle, muxRefFromTmuxTarget } from '@azito/shared';
import type { ServerConfig } from '../servers/Server';
import type { MuxDriverRegistry } from '../tmux/MuxDriverRegistry';
import { paneInfoMatchesRef } from '../tmux/types';
import type { IMuxClient } from '../tmux/IMuxClient';
import type { IServerRepository } from '../servers/Server';
import type { IWindowRepository, Window } from '../windows/Window';
import { guardChatInput, typeChatText, type ChatInputRejection } from './chatInputGuard';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import { findAgentProcessTypes } from './agentProcessDetection';
import { getAgentTranscriptProfile, type InterruptKey } from './sources/profiles';
import { isBareShellCommand } from '../../shared/os/shellCommands';
import { SCREEN_CAPTURE_LINES, tuiAgentKindOfWorkerType } from '../tasks/execution/runtime/workerScreen';
import { classifyQuestionScreen } from './questionScreen';
import { readQuestionPicker } from './pickerReader';
import { runAnswerSequence, type SequenceResult } from './answerSequence';
import type { InteractionContent } from '../notifications/interactionContent';
import type { ScreenProbe } from '../notifications/InteractionMonitor';
import { pickerBlocker, type PickerScreen } from '../notifications/pickerScreen';

// ─── Types ───

export type WindowInputResult = 'ok' | 'window_not_found' | 'pane_not_found' | ChatInputRejection;
export type WindowSignalResult = 'ok' | 'window_not_found' | 'pane_not_found';
/**
 * `verifyAnswerScreen` の結果。`ok`: ペインはいま、送り手が見ていたものと同じ（指紋が一致する）ピッカーを出していて、番号はその選択肢の範囲内にある。
 * `changed`: ピッカーは出しているが、別のもの（指紋が違う・1 問の単一選択の形でない・カーソルが自由入力の行にある・選択肢が `MAX_DIGIT_KEY_OPTIONS` を超える）。`screen` は読み直したその内容で、送り手が表示を差し替えるのに使う。
 * `option_out_of_range`: 同じピッカーだが、番号がその選択肢の範囲外。`not_question_screen`: ピッカーを出していない（エージェントが終わった・別の画面と確かに言える）。
 * `screen_unavailable`: 画面を読めない・読んでも確かに言えない（案内が欠けているなど）・読んで確かめられない種類のペイン（安全側で送らず、質問は閉じない）。
 */
export type AnswerScreenResult =
  | { kind: 'ok' }
  | { kind: 'changed'; screen: PickerScreen }
  | { kind: 'option_out_of_range' | 'not_question_screen' | 'screen_unavailable' | 'window_not_found' | 'pane_not_found' };
/**
 * `findPickerScreen` の結果。`screen`: 窓のペインのうちちょうど 1 つが、読み取れるピッカーを出している。`paneIndex` はそのペイン — 窓にペインが 1 つと確かめられる
 * ときだけ分かり、複数あるときは null（どのペインか決めない）。`absent`: ピッカーを出しているペインが無い・読めない・2 つ以上ある。
 */
export type PickerScreenLookup = { kind: 'screen'; screen: PickerScreen; paneIndex: number | null } | { kind: 'absent' };
/** `resolvePaneIndex` の結果。解決できた場合はそのペインの tmux ペイン index。 */
export type PaneIndexResult = number | 'window_not_found' | 'pane_not_found';

/**
 * AskUserQuestion ピッカーの選択肢番号キー（Issue #338 チャット内回答）。ピッカーは数字キー1発で
 * 該当選択肢を確定するため、選択肢の並び順に対応する '1'〜'9' だけを扱う。回答としての妥当性検証
 * （質問が生きているか・二重送出でないか）は routes.ts 側の責務で、ここは送出可能なキーの型のみ。
 */
export type AnswerKey = '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';

/** A window with more panes than this is searched only as far as this many panes (a question's own pane first); a search that left panes out never says a picker is gone. */
const MAX_PICKER_LOOKUP_PANES = 8;

interface PaneScreen {
  pane: { paneIndex: number };
  kind: 'picker' | 'shell' | 'not_picker' | 'unreadable';
  reading: PickerScreen | null;
}

// ─── Helpers ───

function resolveWindowRef(window: Pick<Window, 'muxRef' | 'tmuxTarget'>) {
  return window.muxRef ?? muxRefFromTmuxTarget(window.tmuxTarget);
}

// ─── Service ───

/**
 * セッション（トランスクリプト JSONL）の存在を前提とせず、ウィンドウに紐づく pane へ直接
 * テキスト送信・制御キー送出を行うサービス（Issue #69 仕様調整3）。TranscriptPaneService は
 * セッションID起点（cwd 突合による候補提示・claude 固定）だが、こちらはウィンドウ起点で
 * 「そのウィンドウの実在」「pane の実在」だけを検証する — セッション JSONL がまだ無い
 * （会話履歴が発生する前）ウィンドウからでもチャットを開始できるようにするための経路。
 */
export class WindowInputService {
  constructor(
    private readonly windowRepo: IWindowRepository,
    private readonly muxDriverRegistry: MuxDriverRegistry,
    private readonly serverRepo: IServerRepository,
    private readonly transportFactory: TransportFactory,
    private readonly wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}

  async sendInput(windowId: number, handle: PaneHandle, text: string, overInput: string | null): Promise<WindowInputResult> {
    const window = this.windowRepo.findById(windowId);
    if (!window) return 'window_not_found';

    const server = this.serverRepo.findByName(window.serverName);
    if (!server) return 'window_not_found';

    const driver = this.muxDriverRegistry.resolve(server);
    const belongsToWindow = await this.paneBelongsToWindow(driver, server, window, handle);
    if (!belongsToWindow) return 'pane_not_found';

    await this.preparePaneForInput(server, handle);
    const workerType = window.workerType ?? await this.detectWorkerType(driver, server, window);
    const rejection = await guardChatInput(driver, server, handle, workerType, text, overInput);
    if (rejection) return rejection;
    await typeChatText(driver, server, handle, text);
    const submitDelayMs = this.resolveSubmitDelay(workerType);
    if (submitDelayMs > 0) await this.wait(submitDelayMs);
    await driver.sendKeysToHandle(server, handle, ['Enter']);
    return 'ok';
  }

  async sendSignal(windowId: number, handle: PaneHandle, action: 'interrupt' | 'key', key?: InterruptKey): Promise<WindowSignalResult> {
    const window = this.windowRepo.findById(windowId);
    if (!window) return 'window_not_found';

    const server = this.serverRepo.findByName(window.serverName);
    if (!server) return 'window_not_found';

    const driver = this.muxDriverRegistry.resolve(server);
    const belongsToWindow = await this.paneBelongsToWindow(driver, server, window, handle);
    if (!belongsToWindow) return 'pane_not_found';

    await this.preparePaneForInput(server, handle);
    const resolvedKey = action === 'interrupt' ? this.resolveInterruptKey(window.workerType) : key as InterruptKey;
    await driver.sendKeysToHandle(server, handle, [resolvedKey]);
    return 'ok';
  }

  /**
   * 数字キーを送る直前の確認: そのペインはいま、送り手が見ていたもの（`fingerprint`）と同じピッカーを出しているか。ピッカーが開いたままエージェントが Stop を出さずに
   * 終わると質問の状態だけが残り、数字がペインのシェルなどに打たれるため、送出の都度画面で確かめる。ハブが持つ質問の内容とは比べない: 番号は画面から読んだものなので、
   * 画面が送り手の見ていたものと同じなら、番号が指す選択肢も同じ。画面が違えば（別の質問・選択肢の文・数・幅の違い）`changed` で、番号は送らない。
   * 前面のコマンドが素のシェルなら質問の画面ではない。前面のコマンドが不明（Windows の misao など、取れないのが普通のホスト）でも、それを理由には止めず画面の
   * 判定で決める。画面を読めない、画面が「ピッカーである」とも「確かに違う」とも言えない、または Claude 以外のペインは確かめられないので `screen_unavailable`（送らない）。
   *
   * 確認と送出の間に待ちを置かないよう、ペイン一覧の取得と copy-mode の解除は画面を読む前に済ませる（読んだ画面が送出時のペインの状態になる）。
   * 送出は `sendAnswerKey`（待ちなし）。確かめてから番号が打たれるまでの間に画面が変わる競合は残る。
   */
  async verifyAnswerScreen(windowId: number, handle: PaneHandle, fingerprint: string, optionNumber: number): Promise<AnswerScreenResult> {
    const target = this.resolveWindowServer(windowId);
    if (target === 'window_not_found') return { kind: target };
    const { window, server } = target;
    const driver = this.muxDriverRegistry.resolve(server);
    if (!(await this.paneBelongsToWindow(driver, server, window, handle))) return { kind: 'pane_not_found' };

    await this.preparePaneForInput(server, handle);
    const screen = await this.readPickerScreen(driver, server, handle, this.lazyWorkerType(driver, server, window));
    if (screen.kind !== 'picker') return { kind: screen.kind === 'not_picker' || screen.kind === 'shell' ? 'not_question_screen' : 'screen_unavailable' };
    const reading = readQuestionPicker(screen.text);
    if (!reading) return { kind: 'screen_unavailable' };
    // 送る直前の読み直しが、単一選択・選択肢が上限内・指紋が一致のすべてを満たさない限り送らない（カードの状態やハブが画面を持っているかには頼らない）。
    if (reading.fingerprint !== fingerprint || pickerBlocker(reading) !== null) return { kind: 'changed', screen: reading };
    return optionNumber >= 1 && optionNumber <= reading.options.length ? { kind: 'ok' } : { kind: 'option_out_of_range' };
  }

  /**
   * 会話ファイルに未回答の質問が残っているとき、窓のどこかにピッカーが出ているかを画面で確かめる（ハブの再起動や合図の取りこぼしのあとに質問を復元するときの、
   * 放棄された質問を出さないための確認）。ピッカーを読めたペインがちょうど 1 つのときだけ、その内容を返す。ペインが 1 つの窓ではそのペインの番号を返し、
   * 複数ペインの窓では「ピッカーがある」ことだけを返す（どのペインかは決めない）。調べるだけで、ペインの状態は変えない。
   */
  async findPickerScreen(windowId: number): Promise<PickerScreenLookup | 'window_not_found'> {
    const scanned = await this.readWindowPickers(windowId, null);
    if (scanned === 'window_not_found') return scanned;
    const shown = scanned.screens.filter(({ reading }) => reading !== null);
    if (shown.length !== 1 || shown[0].reading === null) return { kind: 'absent' };
    return { kind: 'screen', screen: shown[0].reading, paneIndex: scanned.screens.length === 1 ? shown[0].pane.paneIndex : null };
  }

  /**
   * 質問を持っている窓の画面を確かめる（定期の確認）。`paneIndex` は質問の出たペイン（分かっていれば、そのペインのピッカーだけを読み取りとして扱い、先に調べる）。
   * `shown`: そのペインのピッカーを読めた（読んだ内容つき）。`gone` / `ended` は、窓のすべてのペインを調べたときだけ。`unreadable`: ピッカーは出ているが読めない
   * （構造が合わない・別のペインのものだけ）。`unknown`: それ以外（画面を読めない、調べていないペインがある、など）。調べるだけで、ペインの状態は変えない。
   */
  async probeQuestionScreen(windowId: number, paneIndex: number | null): Promise<ScreenProbe | 'window_not_found'> {
    const scanned = await this.readWindowPickers(windowId, paneIndex);
    if (scanned === 'window_not_found') return scanned;
    const own = scanned.screens.find(({ pane, reading }) => reading !== null && (paneIndex === null || pane.paneIndex === paneIndex));
    if (own?.reading) return { kind: 'shown', screen: own.reading };
    if (!scanned.complete || scanned.screens.length === 0) return { kind: 'unknown' };
    if (scanned.screens.every(({ kind }) => kind === 'shell')) return { kind: 'ended' };
    if (scanned.screens.every(({ kind }) => kind === 'shell' || kind === 'not_picker')) return { kind: 'gone' };
    return { kind: scanned.screens.some(({ kind }) => kind === 'picker') ? 'unreadable' : 'unknown' };
  }

  /**
   * 窓の各ペイン（`firstPaneIndex` のペインを先頭に、`MAX_PICKER_LOOKUP_PANES` 個まで）の画面を、ピッカーとして読んだ結果。`reading` はピッカーの構造を
   * 読めたときだけ。`complete` は、窓のすべてのペインを調べたとき。エージェントの種類は、窓に無ければ 1 回だけ決める。
   * `firstPaneIndex` を指定したとき、そのペインのピッカーを読めたらそこで打ち切る（残りのペインは読まず、`complete` は false）。
   */
  private async readWindowPickers(windowId: number, firstPaneIndex: number | null): Promise<{ screens: PaneScreen[]; complete: boolean } | 'window_not_found'> {
    const target = this.resolveWindowServer(windowId);
    if (target === 'window_not_found') return target;
    const { window, server } = target;
    const driver = this.muxDriverRegistry.resolve(server);
    const all = await this.listWindowPanes(driver, server, window);
    const panes = [...all.filter((pane) => pane.paneIndex === firstPaneIndex), ...all.filter((pane) => pane.paneIndex !== firstPaneIndex)].slice(0, MAX_PICKER_LOOKUP_PANES);
    const workerType = this.lazyWorkerType(driver, server, window);
    const screens: PaneScreen[] = [];
    for (const pane of panes) {
      const screen = await this.readPickerScreen(driver, server, pane.paneId as PaneHandle, workerType);
      const reading = screen.kind === 'picker' ? readQuestionPicker(screen.text) : null;
      screens.push({ pane, kind: screen.kind, reading });
      if (firstPaneIndex !== null && reading !== null && pane.paneIndex === firstPaneIndex) return { screens, complete: false };
    }
    return { screens, complete: panes.length === all.length };
  }

  /**
   * 質問への回答の数字キーをペインへ送る。ペインが窓に属すこと・copy-mode の解除・画面の確認は `verifyAnswerScreen` が直前に済ませているので、
   * ここでは何も待たずに送る（確認と送出の間を広げない）。
   */
  async sendAnswerKey(windowId: number, handle: PaneHandle, key: AnswerKey): Promise<'ok' | 'window_not_found'> {
    const target = this.resolveWindowServer(windowId);
    if (target === 'window_not_found') return target;
    await this.muxDriverRegistry.resolve(target.server).sendKeysToHandle(target.server, handle, [key]);
    return 'ok';
  }

  /**
   * 全部の質問への回答を、画面を確かめながらキーで送る（`runAnswerSequence`）。ペインが窓に属すこと・copy-mode の解除・前面が Claude であることは、
   * 始める前に 1 回確かめる。途中の画面は毎回読み直し、質問の画面でなければそこで止まる。
   */
  async sendAnswerSequence(windowId: number, handle: PaneHandle, content: InteractionContent, answers: number[][], isCurrent: () => boolean): Promise<SequenceResult | 'window_not_found'> {
    const target = this.resolveWindowServer(windowId);
    if (target === 'window_not_found') return target;
    const { window, server } = target;
    const driver = this.muxDriverRegistry.resolve(server);
    if (!(await this.paneBelongsToWindow(driver, server, window, handle))) return { kind: 'stopped', hasPressed: false };
    await this.preparePaneForInput(server, handle);
    const workerType = this.lazyWorkerType(driver, server, window);
    return runAnswerSequence({
      read: async () => {
        const screen = await this.readPickerScreen(driver, server, handle, workerType);
        return screen.kind === 'picker' ? readQuestionPicker(screen.text)?.step ?? null : null;
      },
      press: async (key) => { await driver.sendKeysToHandle(server, handle, [key]); },
      isCurrent,
      wait: this.wait,
    }, content, answers);
  }

  private resolveWindowServer(windowId: number): { window: Window; server: ServerConfig } | 'window_not_found' {
    const window = this.windowRepo.findById(windowId);
    const server = window ? this.serverRepo.findByName(window.serverName) : undefined;
    return window && server ? { window, server } : 'window_not_found';
  }

  /** The pane's screen read as an AskUserQuestion picker would be: `picker` (with the text), `shell` (its foreground command is a bare shell), `not_picker` (certainly something else), or `unreadable`. */
  private async readPickerScreen(driver: IMuxClient, server: ServerConfig, handle: PaneHandle, workerType: () => Promise<string | null>): Promise<{ kind: 'picker'; text: string } | { kind: 'shell' | 'not_picker' | 'unreadable' }> {
    const foreground = await driver.paneCommandByHandle(server, handle);
    if (foreground && isBareShellCommand(foreground)) return { kind: 'shell' };
    if (!this.mayShowClaudePicker(await workerType(), foreground)) return { kind: 'unreadable' };
    const screen = await driver.captureScreen(server, handle, SCREEN_CAPTURE_LINES);
    if (screen.code !== 0) return { kind: 'unreadable' };
    const verdict = classifyQuestionScreen(screen.stdout);
    if (verdict === 'picker') return { kind: 'picker', text: screen.stdout };
    return { kind: verdict === 'not_picker' ? 'not_picker' : 'unreadable' };
  }

  /** The window's worker type: the window's own, else detected from its processes. Decided at most once per call of the function returned. */
  private lazyWorkerType(driver: IMuxClient, server: ServerConfig, window: Window): () => Promise<string | null> {
    let detected: Promise<string | null> | undefined;
    return async () => window.workerType ?? (await (detected ??= this.detectWorkerType(driver, server, window)));
  }

  /** The pane can be read as Claude's: its worker type says so, or the type is unknown while the foreground command is too (the question itself came from Claude's hook). */
  private mayShowClaudePicker(workerType: string | null, foreground: string | null): boolean {
    if (workerType === null) return !foreground;
    return tuiAgentKindOfWorkerType(workerType) === 'claude';
  }

  /**
   * paneId が指すペインの tmux ペイン index を返す（Issue #338 チャット内回答）。ウィンドウに
   * 属さない paneId は 'pane_not_found'。回答送出では「クライアントが名指ししたペイン」と
   * 「hook シグナルが発火したペイン」の同一性を確かめる必要があり、両者は表現が違う
   * （%ID と index）ため、突合できる形へ揃えるのがこのメソッドの役割。判定そのもの
   * （一致しなければ回答を成立させない）は InteractionMonitor.claimPendingAnswer 側で、
   * 消費と同じ1ステップとして行う。
   */
  async resolvePaneIndex(windowId: number, paneId: string): Promise<PaneIndexResult> {
    const window = this.windowRepo.findById(windowId);
    if (!window) return 'window_not_found';

    const server = this.serverRepo.findByName(window.serverName);
    if (!server) return 'window_not_found';

    const driver = this.muxDriverRegistry.resolve(server);
    const pane = (await this.listWindowPanes(driver, server, window)).find((p) => p.paneId === paneId);
    return pane ? pane.paneIndex : 'pane_not_found';
  }

  /**
   * copy-mode 判定は MuxCapabilities.copyMode で分岐する。tmux ではスクロールバック閲覧中の
   * send-keys がバッファ選択操作に吸収されるため、解除してから短い待機を挟む。
   * caps はペインが属する mux（handle の形で判別）の driver のものを見る。サーバーの既定 mux の
   * caps ではない（1 台に tmux と misao のペインが並ぶため）。
   */
  private async preparePaneForInput(server: ServerConfig, handle: PaneHandle): Promise<void> {
    const driver = this.muxDriverRegistry.resolveKind(muxKindOfPaneHandle(handle), server);
    if (!driver.caps.copyMode) return;
    const inMode = await driver.isPaneInModeByHandle(server, handle);
    if (!inMode) return;
    await driver.cancelPaneModeByHandle(server, handle);
    await this.wait(100);
  }

  private async detectWorkerType(driver: IMuxClient, server: ServerConfig, window: Window): Promise<string | null> {
    const panes = await this.listWindowPanes(driver, server, window);
    const entries = await this.transportFactory.getTransport(server).listProcesses();
    const types = new Set<string>();
    for (const pane of panes) {
      const pid = await driver.panePidByHandle(server, pane.paneId as PaneHandle);
      if (pid !== null) for (const type of findAgentProcessTypes(entries, pid)) types.add(type);
    }
    return types.size === 1 ? [...types][0] : null;
  }

  private async paneBelongsToWindow(driver: IMuxClient, server: ServerConfig, window: Window, paneId: string): Promise<boolean> {
    const windowPanes = await this.listWindowPanes(driver, server, window);
    return windowPanes.some((p) => p.paneId === paneId);
  }

  private async listWindowPanes(driver: IMuxClient, server: ServerConfig, window: Window) {
    const ref = resolveWindowRef(window);
    const allPanes = await driver.listAllPanes(server);
    return allPanes.filter((p) => paneInfoMatchesRef(p, ref));
  }

  private resolveInterruptKey(workerType: string | null): InterruptKey {
    if (workerType === null) return 'C-c';
    return getAgentTranscriptProfile(workerType)?.interruptKey ?? 'C-c';
  }

  private resolveSubmitDelay(workerType: string | null): number {
    if (workerType === null) return 0;
    return getAgentTranscriptProfile(workerType)?.submitDelayMs ?? 0;
  }
}
