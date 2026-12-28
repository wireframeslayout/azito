import fs from 'fs';
import path from 'path';
import os from 'os';
import { stripReferenceBlock } from '@azito/shared';
import { isRecord, truncateText, scanSessionTailState, withoutReferences, TOOL_USE_INPUT_LIMIT, TOOL_RESULT_TEXT_LIMIT } from './entryHelpers';
import { readChunk, readInitialWindow, readIncrementalWindow, readBeforeWindow } from './jsonlWindowReader';
import { withAttachments } from '../media/attachmentMedia';
import { imageMediaId, parseMediaId, type ImageLine } from '../media/mediaId';
import { imageAt, imageBlock, imageData, readLineAt } from '../media/transcriptImage';
import type {
  ReadSessionBeforeResult,
  ReadSessionResult,
  SessionSummary,
  SessionTailState,
  TranscriptBlock,
  TranscriptEntry,
  TranscriptEntryType,
  TranscriptReader,
  ReadBudget,
  ListSessionsOptions,
} from './TranscriptSource';

// ─── Codex CLI (~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl) 用ソース ───
//
// 1行1JSON `{timestamp, type, payload}`。実データで確認した type:
//   session_meta（payload.id=セッションUUID, payload.cwd） / turn_context / event_msg
//   （user_message/agent_message/task_started/task_complete/token_count 等、response_item と
//   内容が重複するため無視。ただし payload.type === 'turn_aborted'（ユーザーによる中断、
//   payload.reason: 'interrupted'）のみ例外的に 'interrupted' エントリへ変換する — 対応する
//   response_item が書かれないため、これを見逃すと中断後も最後の可視エントリがツール結果のままになり、
//   フロントの liveStatus が誤って「応答待ち」を表示し続けてしまう） / response_item（payload.type: message/reasoning/function_call/
//   function_call_output/custom_tool_call/custom_tool_call_output のみを変換。custom_tool_call は
//   apply_patch/exec 等の freeform ツール呼び出しで、input は文字列（生パッチ/スクリプト本文）。
//   対応する custom_tool_call_output.output は文字列・{type:'input_text',text}形の配列・null のいずれも
//   実データで確認（配列は text を連結）。local_shell_call 等のその他 type は実データ未確認のため未対応でスキップ。

// ─── ID Format ───
//
// function_call/function_call_output・custom_tool_call/custom_tool_call_output は呼び出しと結果が
// 同じ call_id を共有するため、uuid は `${callId}:call` / `${callId}:output` で一意化する
// （同一 call_id をそのまま uuid にすると React の key が重複する）。

// ─── Constants ───

const PREVIEW_LENGTH = 120;
/** 軽量一覧（metadataOnly）の最初の試行で先頭から読むバイト数。cwd が見つからなければ previewScanBytes まで読み直す。 */
const METADATA_QUICK_SCAN_BYTES = 64 * 1024;
/** session_meta は先頭行、最初のユーザー発話は developer/environment_context に続く数行後に来るため、
 * Claude（20行）より広めに走査する。 */
const PREVIEW_SCAN_LINES = 200;
const TAIL_ENTRY_LIMIT = 500;
const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether `sessionId` has the UUID form Codex gives a conversation (thread) ID. */
export function isCodexSessionId(sessionId: string): boolean {
  return SESSION_ID_PATTERN.test(sessionId);
}
const SESSION_FILE_PATTERN = /^rollout-.+-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;
const ROLLOUT_META_READ_BYTES = 512 * 1024;

/** The conversation (thread) id in a rollout file name (`rollout-...-<uuid>.jsonl`), or null for any other file. */
export function codexSessionIdFromRolloutPath(filePath: string): string | null {
  const match = SESSION_FILE_PATTERN.exec(path.basename(filePath));
  return match ? match[1] : null;
}

export type CodexRolloutKind = 'main' | 'excluded' | 'unknown';

/**
 * Classifies a rollout by its first `session_meta` record: a conversation of its own (`main`), a subagent's (`excluded`), or
 * anything that cannot be read or classified with certainty (`unknown`): a missing or unreadable file, a truncated or
 * oversized first line, invalid JSON, another record. The caller must not guess a conversation from `unknown`. One made by
 * `codex exec` is `main`: it can be resumed in a window, and what is running in the window is told by its process.
 */
export function classifyCodexRolloutFile(filePath: string): CodexRolloutKind {
  let fd: number;
  try {
    fd = fs.openSync(filePath, 'r');
  } catch {
    return 'unknown';
  }
  try {
    const size = fs.fstatSync(fd).size;
    if (size === 0) return 'unknown';
    const chunk = readChunk(fd, size, 0, ROLLOUT_META_READ_BYTES).toString('utf-8');
    const newline = chunk.indexOf('\n');
    if (newline < 0) return 'unknown';
    const record: unknown = JSON.parse(chunk.slice(0, newline));
    if (!isRecord(record) || record.type !== 'session_meta' || !isRecord(record.payload)) return 'unknown';
    const payload = record.payload;
    if (payload.thread_source === 'subagent'
      || (isRecord(payload.source) && 'subagent' in payload.source)
      || (typeof payload.parent_thread_id === 'string' && payload.parent_thread_id.length > 0)) {
      return 'excluded';
    }
    return 'main';
  } catch {
    return 'unknown';
  } finally {
    try { fs.closeSync(fd); } catch { /* already unreadable */ }
  }
}
/**
 * ファイル名先頭の作成時刻部分（`rollout-YYYY-MM-DDThh-mm-ss-<uuid>.jsonl`）。実データ確認:
 * この時刻はファイル作成時のローカル時刻（system timezone）で、UTC ではない
 * （コロンがファイル名に使えないため `-` に置換されているのみで、タイムゾーン情報は無い）。
 * そのため Date.UTC ではなく `new Date(y, m-1, d, h, mi, s)`（ローカル時刻として解釈）で
 * epoch ms に変換する必要がある — プロセス起動時刻（同一マシンのローカル時刻基準）と比較するため。
 */
const SESSION_FILE_TIMESTAMP_PATTERN =
  /^rollout-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/i;

/** ファイル名から作成時刻（epoch ms）を取り出す。パターン不一致・不正な日時なら null。 */
function parseCreatedMsFromFilename(file: string): number | null {
  const match = SESSION_FILE_TIMESTAMP_PATTERN.exec(path.basename(file));
  if (!match) return null;
  const [, year, month, day, hour, minute, second] = match;
  const ms = new Date(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)).getTime();
  return Number.isNaN(ms) ? null : ms;
}
/**
 * Codex CLI が role=user の message に自動注入する定型テキストのプレフィックス（実データで確認）。
 * `<environment_context>`（毎ターン注入のcwd/日時情報）、`<recommended_plugins>`（未インストールプラグイン一覧）、
 * `<turn_aborted>`（中断通知）、`# AGENTS.md instructions`（AGENTS.md の自動読み込み）。
 * これらは実際のユーザー入力ではないため、該当する content ブロックを除外する（フォールバック合成ではなく除外）。
 */
const SYNTHETIC_USER_TEXT_PREFIXES = ['<environment_context>', '<recommended_plugins>', '<turn_aborted>', '# AGENTS.md instructions'];

function isSyntheticUserText(text: string): boolean {
  const trimmed = text.trim();
  return SYNTHETIC_USER_TEXT_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}
const DEFAULT_INITIAL_READ_MAX_BYTES = 5 * 1024 * 1024;
const DEFAULT_INCREMENTAL_READ_MAX_BYTES = 5 * 1024 * 1024;
/**
 * Codex は session_meta の base_instructions（システムプロンプト全文、~20KB）や developer/user の
 * skills・plugins・AGENTS.md 注入ブロックを毎セッション冒頭にインラインで記録するため、実データでは
 * 最初の実ユーザー発話に到達するまでに 200KB を超えることがある（Claude の 64KB では足りない）。
 */
const DEFAULT_PREVIEW_SCAN_BYTES = 512 * 1024;

export interface CodexTranscriptSourceOptions {
  initialReadMaxBytes?: number;
  incrementalReadMaxBytes?: number;
  previewScanBytes?: number;
  homeDir?: string;
}

// ─── File enumeration ───

function resolveSessionsDir(baseDir?: string): string {
  return baseDir ?? path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex'), 'sessions');
}

/** sessions/YYYY/MM/DD/rollout-*.jsonl を列挙する（日付3階層固定）。 */
function listSessionFiles(sessionsDir: string): { file: string; sessionId: string }[] {
  const results: { file: string; sessionId: string }[] = [];
  let years: fs.Dirent[];
  try {
    years = fs.readdirSync(sessionsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const year of years) {
    if (!year.isDirectory()) continue;
    const yearPath = path.join(sessionsDir, year.name);
    let months: fs.Dirent[];
    try {
      months = fs.readdirSync(yearPath, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const month of months) {
      if (!month.isDirectory()) continue;
      const monthPath = path.join(yearPath, month.name);
      let days: fs.Dirent[];
      try {
        days = fs.readdirSync(monthPath, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const day of days) {
        if (!day.isDirectory()) continue;
        const dayPath = path.join(monthPath, day.name);
        let files: fs.Dirent[];
        try {
          files = fs.readdirSync(dayPath, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const file of files) {
          if (!file.isFile()) continue;
          const match = SESSION_FILE_PATTERN.exec(file.name);
          if (!match) continue;
          results.push({ file: path.join(dayPath, file.name), sessionId: match[1] });
        }
      }
    }
  }
  return results;
}

// ─── Preview / cwd scan ───

interface SessionScanResult {
  preview: string;
  cwd: string | null;
}

function extractUserPreviewText(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  for (const item of content) {
    if (isRecord(item) && item.type === 'input_text' && typeof item.text === 'string') {
      const trimmed = item.text.trim();
      if (trimmed.length > 0 && !isSyntheticUserText(trimmed)) {
        return trimmed;
      }
    }
  }
  return null;
}

/** 一覧表示用に、ファイル先頭 previewScanBytes 分だけを走査して preview テキストと cwd を拾う。 */
function scanSessionMeta(file: string, previewScanBytes: number, metadataOnly = false): SessionScanResult {
  if (!metadataOnly) return scanSessionMetaOnce(file, previewScanBytes, false);
  // 軽量一覧: preview を作らないだけで、cwd の探索範囲は通常の一覧と同じ（previewScanBytes）。多くは先頭の
  // 小さな読み取りで cwd が見つかるので、まずそれで試し、見つからないときだけ通常の範囲まで読み直す。
  const quick = scanSessionMetaOnce(file, Math.min(previewScanBytes, METADATA_QUICK_SCAN_BYTES), true);
  if (quick.cwd !== null || previewScanBytes <= METADATA_QUICK_SCAN_BYTES) return quick;
  return scanSessionMetaOnce(file, previewScanBytes, true);
}

function scanSessionMetaOnce(file: string, previewScanBytes: number, metadataOnly: boolean): SessionScanResult {
  let content: string;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      content = readChunk(fd, size, 0, previewScanBytes).toString('utf-8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return { preview: '', cwd: null };
  }

  let preview = '';
  let cwd: string | null = null;
  const lines = content.split('\n');
  for (let i = 0; i < Math.min(lines.length, PREVIEW_SCAN_LINES); i++) {
    const line = lines[i];
    if (!line) continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(record)) continue;

    if (cwd === null && record.type === 'session_meta' && isRecord(record.payload) && typeof record.payload.cwd === 'string') {
      cwd = record.payload.cwd;
    }

    if (
      !metadataOnly &&
      !preview &&
      record.type === 'response_item' &&
      isRecord(record.payload) &&
      record.payload.type === 'message' &&
      record.payload.role === 'user'
    ) {
      const text = extractUserPreviewText(record.payload.content);
      if (text) preview = stripReferenceBlock(text).slice(0, PREVIEW_LENGTH);
    }

    if (metadataOnly ? cwd !== null : preview && cwd !== null) break;
  }
  return { preview, cwd };
}

// ─── response_item → TranscriptEntry normalization ───

/**
 * message.content の各要素を text ブロックへ変換する。Codex は1つの user message の中に
 * 自動注入テキスト（recommended_plugins/AGENTS.md/environment_context）と実際のユーザー入力とを
 * 同じ content 配列に混在させて記録することがあるため、要素単位で合成テキストを除外する。
 */
function imageBlocks(content: unknown, line: ImageLine): TranscriptBlock[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((item, index) => {
    const data = imageData(item);
    return data === null ? [] : [imageBlock(data, imageMediaId(line, index, null))];
  });
}

function normalizeMessageBlocks(content: unknown, line: ImageLine): TranscriptBlock[] {
  if (!Array.isArray(content)) return [];
  const blocks: TranscriptBlock[] = [];
  for (const [index, item] of content.entries()) {
    if (!isRecord(item)) continue;
    const data = imageData(item);
    if (data !== null) {
      blocks.push(imageBlock(data, imageMediaId(line, index, null)));
      continue;
    }
    if ((item.type === 'input_text' || item.type === 'output_text') && typeof item.text === 'string' && item.text.length > 0) {
      if (isSyntheticUserText(item.text)) continue;
      blocks.push({ kind: 'text', text: item.text });
    }
  }
  return blocks;
}

function normalizeReasoningBlocks(summary: unknown): TranscriptBlock[] {
  if (!Array.isArray(summary)) return [];
  const blocks: TranscriptBlock[] = [];
  for (const item of summary) {
    if (isRecord(item) && item.type === 'summary_text' && typeof item.text === 'string' && item.text.length > 0) {
      blocks.push({ kind: 'thinking', text: item.text });
    }
  }
  return blocks;
}

/** role=developer はシステムプロンプト注入（permission/collaboration instructions）で毎ターン繰り返されるため除外する。 */
function normalizeMessageEntryType(role: unknown): TranscriptEntryType | null {
  if (role === 'user') return 'user';
  if (role === 'assistant') return 'assistant';
  if (role === 'system') return 'system';
  return null;
}

/**
 * custom_tool_call_output.output は文字列（生テキスト）・配列（{type:'input_text', text} 等の
 * ブロック列）・null のいずれもあり得る（実データで確認）。配列は text プロパティを持つ要素を
 * 連結し、それ以外（null 等）は既存の function_call_output と同じ JSON.stringify フォールバックに揃える。
 */
function normalizeToolOutputText(output: unknown): string {
  if (typeof output === 'string') return output;
  if (Array.isArray(output)) {
    return output
      .filter((item): item is Record<string, unknown> => isRecord(item) && typeof item.text === 'string')
      .map((item) => item.text as string)
      .join('\n');
  }
  return JSON.stringify(output ?? '');
}

/** An output's list without its pictures, which are shown as blocks of their own. */
function withoutImages(output: unknown): unknown {
  return Array.isArray(output) ? output.filter((item) => imageData(item) === null) : output;
}

/**
 * call_id を持つ response_item（function_call/function_call_output, custom_tool_call/
 * custom_tool_call_output）の uuid を生成する。呼び出しと結果は同じ call_id を共有するため、
 * `:call` / `:output` サフィックスで一意化する（React key 重複防止）。
 */
function callUuid(callId: string, direction: 'call' | 'output'): string {
  return `${callId}:${direction}`;
}

/** The key a record's image IDs carry: a call has an ID, a message of Codex has none. */
const imageKeyOf = (callId: string | null): string => (callId !== null && /^[A-Za-z0-9_-]{1,200}$/.test(callId) ? callId : '-');

function normalizeResponseItem(record: Record<string, unknown>, callId: string | null, fallbackUuid: string, place: Omit<ImageLine, 'key'>): TranscriptEntry | null {
  const line: ImageLine = { ...place, key: imageKeyOf(callId) };
  const payload = record.payload;
  if (!isRecord(payload)) return null;
  const timestamp = typeof record.timestamp === 'string' ? record.timestamp : null;

  switch (payload.type) {
    case 'message': {
      const entryType = normalizeMessageEntryType(payload.role);
      if (entryType === null) return null;
      const blocks = normalizeMessageBlocks(payload.content, line);
      if (blocks.length === 0) return null;
      return withoutReferences({ uuid: fallbackUuid, type: entryType, timestamp, blocks });
    }
    case 'reasoning': {
      const blocks = normalizeReasoningBlocks(payload.summary);
      if (blocks.length === 0) return null;
      return { uuid: fallbackUuid, type: 'assistant', timestamp, blocks };
    }
    case 'function_call': {
      if (typeof payload.name !== 'string') return null;
      const argsText = typeof payload.arguments === 'string' ? payload.arguments : JSON.stringify(payload.arguments ?? {});
      const { text, truncated } = truncateText(argsText, TOOL_USE_INPUT_LIMIT);
      const uuid = callId ? callUuid(callId, 'call') : fallbackUuid;
      return { uuid, type: 'tool', timestamp, blocks: [{ kind: 'tool_use', name: payload.name, input: text, truncated }] };
    }
    case 'function_call_output': {
      const rawOutput = typeof payload.output === 'string' ? payload.output : JSON.stringify(withoutImages(payload.output) ?? '');
      const { text, truncated } = truncateText(rawOutput, TOOL_RESULT_TEXT_LIMIT);
      const uuid = callId ? callUuid(callId, 'output') : fallbackUuid;
      return { uuid, type: 'tool', timestamp, blocks: [{ kind: 'tool_result', text, truncated }, ...imageBlocks(payload.output, line)] };
    }
    case 'custom_tool_call': {
      // freeform ツール（apply_patch/exec 等）。input は実データ上つねに文字列（生スクリプト/パッチ本文）。
      if (typeof payload.name !== 'string') return null;
      const argsText = typeof payload.input === 'string' ? payload.input : JSON.stringify(payload.input ?? {});
      const { text, truncated } = truncateText(argsText, TOOL_USE_INPUT_LIMIT);
      const uuid = callId ? callUuid(callId, 'call') : fallbackUuid;
      return { uuid, type: 'tool', timestamp, blocks: [{ kind: 'tool_use', name: payload.name, input: text, truncated }] };
    }
    case 'custom_tool_call_output': {
      const rawOutput = normalizeToolOutputText(withoutImages(payload.output));
      const { text, truncated } = truncateText(rawOutput, TOOL_RESULT_TEXT_LIMIT);
      const uuid = callId ? callUuid(callId, 'output') : fallbackUuid;
      return { uuid, type: 'tool', timestamp, blocks: [{ kind: 'tool_result', text, truncated }, ...imageBlocks(payload.output, line)] };
    }
    default:
      // local_shell_call 等、実データで未確認の type は変換不能としてスキップする（フォールバック合成禁止）
      return null;
  }
}

/**
 * event_msg 行のうち payload.type === 'turn_aborted'（ユーザーによる中断）のみを 'interrupted'
 * エントリへ変換する。それ以外の event_msg は response_item と重複するため引き続き無視（null）。
 * uuid は対応する call_id を持たないため、呼び出し側の行インデックス由来の fallbackUuid をそのまま使う。
 */
function normalizeEventMsg(record: Record<string, unknown>, fallbackUuid: string): TranscriptEntry | null {
  const payload = record.payload;
  if (!isRecord(payload) || payload.type !== 'turn_aborted') return null;
  const timestamp = typeof record.timestamp === 'string' ? record.timestamp : null;
  return { uuid: fallbackUuid, type: 'interrupted', timestamp, blocks: [] };
}

/** buildParseLine の戻り値。parseLine 本体に加え、この読み取りウィンドウ終了時点での最新モデル名を取得できる。 */
interface ParseLineHandle {
  parseLine: (line: string, lineStart: number) => TranscriptEntry | null;
  /** このウィンドウ内で観測した turn_context.payload.model の最新値（seedModel 由来も含む）。1件も無ければ undefined。 */
  getCurrentModel: () => string | undefined;
}

/**
 * 1行 → TranscriptEntry のパーサを作る。call_id を持つ function_call/function_call_output・
 * custom_tool_call/custom_tool_call_output は、それを uuid のベースに使う（呼び出しと結果の
 * 対応が視覚的にも安定する）。呼び出しと結果は同じ call_id を共有するため normalizeResponseItem
 * 側で `:call`/`:output` サフィックスを付けて一意化する。id を持たない message/reasoning は、
 * この読み取りウィンドウ内の行インデックスから安定生成する（windowKey は offset 単位で一意なため、
 * ウィンドウをまたいだ衝突はない）。
 *
 * turn_context.payload.model（実データで確認、Issue #338 followup）: そのターン以降の assistant
 * エントリ（message role=assistant・reasoning）へ付与するモデル名。turn_context 自体はエントリ化
 * しない。この関数自身のクロージャ寿命は1回の読み取りウィンドウだが、seedModel（呼び出し側が
 * CodexTranscriptSource.lastKnownModel キャッシュから渡す、直前の増分読みで観測した最新モデル）で
 * 初期値を与えられる — ライブポーリングの増分読みで turn_context と assistant 応答が別ポーリングに
 * 分かれても model が欠落しないようにするため（レビュー指摘: Issue #338 followup Important 1）。
 * 後方ページング（readSessionBefore）は seedModel を渡さない — 直前の turn_context が本当に窓外の
 * ケースは model 無しのままでよい（フォールバック合成はしない）。
 */
function buildParseLine(windowKey: string, conversation: string, seedModel?: string): ParseLineHandle {
  let index = 0;
  let currentModel: string | undefined = seedModel;
  const parseLine = (line: string, lineStart: number): TranscriptEntry | null => {
    const currentIndex = index;
    index += 1;
    if (!line) return null;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      return null;
    }
    if (!isRecord(record)) return null;
    const fallbackUuid = `${windowKey}-${currentIndex}`;

    if (record.type === 'turn_context') {
      const payload = record.payload;
      if (isRecord(payload) && typeof payload.model === 'string') currentModel = payload.model;
      return null;
    }

    if (record.type === 'event_msg') return normalizeEventMsg(record, fallbackUuid);
    if (record.type !== 'response_item') return null;

    const payload = record.payload;
    const callId = isRecord(payload) && typeof payload.call_id === 'string' ? payload.call_id : null;
    const entry = normalizeResponseItem(record, callId, fallbackUuid, { conversation, subagent: null, offset: lineStart });
    if (entry && entry.type === 'assistant' && currentModel !== undefined) entry.model = currentModel;
    return entry;
  };
  return { parseLine, getCurrentModel: () => currentModel };
}

/** What a screen is shown of a message: the block of references is taken off where the line is parsed, then the attached paths here. */
function asShown(
  parseLine: ParseLineHandle['parseLine'],
  attachmentFolders: readonly string[] | undefined,
  homeDir: string | undefined,
): ParseLineHandle['parseLine'] {
  if (!attachmentFolders) return parseLine;
  return (line, lineStart) => {
    const entry = parseLine(line, lineStart);
    return entry && withAttachments(entry, attachmentFolders, homeDir);
  };
}

// ─── Source ───

export class CodexTranscriptSource implements TranscriptReader {
  readonly agentType = 'codex';

  private readonly initialReadMaxBytes: number;
  private readonly incrementalReadMaxBytes: number;
  private readonly previewScanBytes: number;
  private readonly homeDir: string | undefined;

  constructor(
    private readonly sessionsDirOverride?: string,
    options: CodexTranscriptSourceOptions = {},
  ) {
    this.initialReadMaxBytes = options.initialReadMaxBytes ?? DEFAULT_INITIAL_READ_MAX_BYTES;
    this.incrementalReadMaxBytes = options.incrementalReadMaxBytes ?? DEFAULT_INCREMENTAL_READ_MAX_BYTES;
    this.previewScanBytes = options.previewScanBytes ?? DEFAULT_PREVIEW_SCAN_BYTES;
    this.homeDir = options.homeDir;
  }

  /**
   * sessionId → ファイルパスのキャッシュ（インスタンス寿命内で保持）。readSession は 2秒ポーリングで
   * 呼ばれるため、毎回 sessions 配下を再帰走査するとサーバー台数×セッション数に比例してコストが増える。
   * キャッシュヒット時は fs.existsSync でファイルの生存だけ確認して使い回す。消えていた場合と、
   * 新規セッション（キャッシュミス）の場合のみ scanSessionFiles() で再走査する。
   */
  private readonly sessionFileCache = new Map<string, string>();

  /**
   * sessionId → 直近の増分読み（readSession の offset 指定パス）で観測した turn_context のモデル名
   * （インスタンス寿命内で保持、Issue #338 followup Important 1）。ライブポーリングは同一 sessionId に
   * 対し offset を毎回進めながら readSession を呼ぶが、turn_context と対応する assistant 応答が
   * 別ポーリングの読み取りウィンドウに分かれると、1回の buildParseLine 呼び出し（1ウィンドウ限りの
   * クロージャ）だけでは model を見失う。次回の増分読みをこのキャッシュから seed することで、
   * ポーリング境界をまたいでも直近のモデルを引き継ぐ。初回読み（offset 未指定）と後方ページング
   * （readSessionBefore）はこのキャッシュを参照しない（前者は新規セッション表示、後者は過去分の
   * 読み直しであり、直前の turn_context が窓外なら model 無し表示のままでよい — フォールバック禁止）。
   * offset は「このモデルを観測した時点で読み終えた nextOffset」を持ち、更新は単調増加のときのみ行う
   * （通常は単一の順序だったポーリングだが、念のための防御）。
   */
  private readonly lastKnownModel = new Map<string, { offset: number; model: string }>();

  private sessionsDir(): string {
    return resolveSessionsDir(this.sessionsDirOverride);
  }

  /** テストから走査回数を spy できるよう、実際の再帰走査呼び出しをメソッドに切り出す。 */
  private scanSessionFiles(): { file: string; sessionId: string }[] {
    return listSessionFiles(this.sessionsDir());
  }

  private warmSessionFileCache(files: { file: string; sessionId: string }[]): void {
    for (const { sessionId, file } of files) {
      this.sessionFileCache.set(sessionId, file);
    }
  }

  listSessions(limit = 50, options: ListSessionsOptions = {}): SessionSummary[] {
    const files = this.scanSessionFiles();
    this.warmSessionFileCache(files);

    const stated: { file: string; sessionId: string; stat: fs.Stats }[] = [];
    for (const { file, sessionId } of files) {
      let stat: fs.Stats;
      try {
        stat = fs.statSync(file);
      } catch {
        continue;
      }
      stated.push({ file, sessionId, stat });
    }

    stated.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
    const limited = stated.slice(0, limit);

    return limited.map(({ file, sessionId, stat }) => {
      const { preview, cwd } = scanSessionMeta(file, this.previewScanBytes, options.metadataOnly === true);
      return {
        sessionId,
        agentType: this.agentType,
        // Claude の projectDir（プロジェクトディレクトリ名）相当の情報が Codex には無いため、cwd basename で代替する。
        projectDir: cwd ? path.basename(cwd) : sessionId,
        cwd,
        mtimeMs: stat.mtimeMs,
        sizeBytes: stat.size,
        preview,
      };
    });
  }

  /** The rollout file of a conversation (`rollout-*.jsonl`), or null when Codex has none for that ID. */
  findSessionFile(sessionId: string): string | null {
    if (!isCodexSessionId(sessionId)) return null;

    const cached = this.sessionFileCache.get(sessionId);
    if (cached !== undefined) {
      if (fs.existsSync(cached)) return cached;
      this.sessionFileCache.delete(sessionId);
    }

    const files = this.scanSessionFiles();
    this.warmSessionFileCache(files);
    const match = files.find((f) => f.sessionId === sessionId);
    return match ? match.file : null;
  }

  getSessionCwd(sessionId: string): { cwd: string | null } | null {
    const file = this.findSessionFile(sessionId);
    if (!file) return null;
    const { cwd } = scanSessionMeta(file, this.previewScanBytes);
    return { cwd };
  }

  getSessionMtimeMs(sessionId: string): number | null {
    const file = this.findSessionFile(sessionId);
    if (!file) return null;
    try {
      return fs.statSync(file).mtimeMs;
    } catch {
      return null;
    }
  }

  getSessionCreatedMs(sessionId: string): number | null {
    const file = this.findSessionFile(sessionId);
    if (!file) return null;
    return parseCreatedMsFromFilename(file);
  }

  readImage(mediaId: string): Buffer | null {
    const ref = parseMediaId(mediaId);
    if (ref?.kind !== 'image' || ref.subagent !== null) return null;
    const file = this.findSessionFile(ref.conversation);
    if (!file) return null;
    let fd: number;
    try {
      fd = fs.openSync(file, 'r');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    try {
      const line = readLineAt(fd, fs.fstatSync(fd).size, ref.offset);
      if (line === null) return null;
      let record: unknown;
      try {
        record = JSON.parse(line);
      } catch {
        return null;
      }
      if (!isRecord(record) || record.type !== 'response_item' || !isRecord(record.payload)) return null;
      const { payload } = record;
      const callId = typeof payload.call_id === 'string' ? payload.call_id : null;
      if (imageKeyOf(callId) !== ref.key) return null;
      return imageAt(payload.type === 'message' ? payload.content : payload.output, ref.index, ref.inner);
    } finally {
      fs.closeSync(fd);
    }
  }

  readSession(sessionId: string, offset?: number, budget: ReadBudget = {}, attachmentFolders?: readonly string[]): ReadSessionResult | null {
    const file = this.findSessionFile(sessionId);
    if (!file) return null;

    let fd: number;
    try {
      fd = fs.openSync(file, 'r');
    } catch {
      return null;
    }

    try {
      const size = fs.fstatSync(fd).size;
      const windowKey = offset === undefined ? 'i' : String(offset);
      // 増分読み（offset 指定）のみキャッシュから seed する。初回読みは新規表示扱いで seed しない。
      const seedModel = offset !== undefined ? this.lastKnownModel.get(sessionId)?.model : undefined;
      const handle = buildParseLine(windowKey, sessionId, seedModel);
      const parseLine = asShown(handle.parseLine, attachmentFolders, this.homeDir);
      const { getCurrentModel } = handle;
      const result = offset === undefined
        ? readInitialWindow(fd, size, this.initialReadMaxBytes, parseLine, TAIL_ENTRY_LIMIT)
        : readIncrementalWindow(fd, size, offset, this.incrementalReadMaxBytes, parseLine, budget);
      this.rememberModel(sessionId, result.nextOffset, getCurrentModel());
      return result;
    } finally {
      fs.closeSync(fd);
    }
  }

  /** lastKnownModel キャッシュを更新する。単調増加のときのみ上書きする（読み取り順序が乱れても古い値で巻き戻さない）。 */
  private rememberModel(sessionId: string, nextOffset: number, model: string | undefined): void {
    if (model === undefined) return;
    const cached = this.lastKnownModel.get(sessionId);
    if (cached && nextOffset < cached.offset) return;
    this.lastKnownModel.set(sessionId, { offset: nextOffset, model });
  }

  readSessionBefore(sessionId: string, before: number, budget: ReadBudget = {}, attachmentFolders?: readonly string[]): ReadSessionBeforeResult | null {
    const file = this.findSessionFile(sessionId);
    if (!file) return null;

    let fd: number;
    try {
      fd = fs.openSync(file, 'r');
    } catch {
      return null;
    }

    try {
      const size = fs.fstatSync(fd).size;
      // 後方ページングは lastKnownModel を seed も更新もしない（過去分の読み直しであり、直前の
      // turn_context が窓外なら model 無し表示のままでよい。フォールバック合成はしない）。
      const parseLine = asShown(buildParseLine(`b${before}`, sessionId).parseLine, attachmentFolders, this.homeDir);
      return readBeforeWindow(fd, size, before, this.incrementalReadMaxBytes, parseLine, budget);
    } finally {
      fs.closeSync(fd);
    }
  }

  /**
   * 末尾からエスカレーション後方スキャン（16KB → 64KB → 256KB）で最初の意味あるエントリを分類する。
   * buildParseLine と同じ変換（normalizeResponseItem/normalizeEventMsg）を使うため、'reasoning' は
   * Claude の thinking ブロックと同じ type:'assistant' 形に正規化され、classifyTailEntry が
   * エージェント非依存に扱える。単発窓では末尾の大型レコードで意味あるエントリに届かないことが
   * あるためウィンドウを段階的に広げる（詳細は scanSessionTailState のコメント参照）。
   */
  async getSessionTailState(sessionId: string): Promise<SessionTailState> {
    const file = this.findSessionFile(sessionId);
    if (!file) return { state: 'unknown', lastEntryTimestampMs: null };

    try {
      const fd = fs.openSync(file, 'r');
      try {
        const size = fs.fstatSync(fd).size;
        const { parseLine } = buildParseLine('tail', sessionId);
        return scanSessionTailState(fd, size, parseLine);
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return { state: 'unknown', lastEntryTimestampMs: null };
    }
  }
}
