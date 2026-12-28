import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  candidateMatchRank,
  rankCandidates,
  replaceSuggestWord,
  suggestTriggerAt,
  wordForChoice,
  type InputCandidate,
  type InputCandidateOption,
  type SuggestTrigger,
  type TextReplacement,
  textWithoutWord,
} from './suggestWords';
import { formatWindowId } from '@azito/shared';

const FILE_DEBOUNCE_MS = 150;
const MAX_FILE_ROWS = 30;
const MAX_CANDIDATE_ROWS = 50;
/** Few, so that the files under them stay in reach; typing narrows them. */
export const MAX_CONVERSATION_ROWS = 8;

const NO_ACTIONS: readonly ComposerAction[] = [];

const KIND_ORDER = { command: 0, skill: 1, agent: 2 } as const;

export type SuggestSection = 'azito' | 'command' | 'skill' | 'agent' | 'conversation' | 'file';

/** A chat or window `@` can name. */
export interface ConversationChoice {
  number: number;
  name: string;
  /** The name was made from the number (a chat without a title): the number is not said twice. */
  isNumbered: boolean;
  /** Its kind, project, server and state in words. */
  description: string;
}

/** An operation of AZITO itself, written like a command of the agent and never sent to it. */
export interface ComposerAction {
  /** Without the `/`. */
  name: string;
  description: string;
  /** `argument`: what was written after its name. Null when it was done; otherwise why not, and what was written stays. */
  run: (argument: string) => string | null;
}

export interface SuggestMatch {
  start: number;
  length: number;
}

type RowAction =
  | { kind: 'candidate'; candidate: InputCandidate }
  | { kind: 'file'; path: string }
  | { kind: 'conversation'; number: number }
  | { kind: 'azito'; composerAction: ComposerAction }
  | { kind: 'option'; option: InputCandidateOption };

export interface SuggestRow {
  value: string;
  label: string;
  description?: string;
  hint?: string;
  match?: SuggestMatch;
  section?: SuggestSection;
  action: RowAction;
}

export interface UseInputSuggestOptions {
  text: string;
  caret: number;
  /** Identity of the conversation/window: a change closes everything until the text changes again. */
  targetKey: string;
  enabled: boolean;
  candidates: readonly InputCandidate[];
  status: 'loading' | 'ready' | 'unavailable';
  searchFiles?: (query: string, signal: AbortSignal) => Promise<string[]>;
  /** The chats and windows for what follows `@`, at once: nothing is fetched for them here. */
  findConversations?: (query: string) => ConversationChoice[];
  actions?: readonly ComposerAction[];
  /** An operation was chosen; `rest` is what else was written. */
  onRunAction: (action: ComposerAction, argument: string, rest: string) => void;
  onReplaceText: (next: TextReplacement) => void;
  /** Sends `text` by itself for the word at `word`; what else is written stays in the input. */
  onSendOption: (text: string, word: { start: number; end: number }) => void;
  reload: () => void;
}

export interface InputSuggestView {
  open: boolean;
  stage: 'candidates' | 'options';
  optionTitle?: string;
  rows: SuggestRow[];
  highlight: number;
  activeValue?: string;
  notice: 'loading' | 'unavailable' | null;
  fileSearchFailed: boolean;
  onSelect: (value: string) => void;
  onRetry: () => void;
  onDismiss: () => void;
  /** Keeps closed for `next`, a text put in from the history: ↑ goes on through the history. Typing opens it again. */
  stayClosedFor: (next: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
}

interface Dismissed {
  targetKey: string;
  start: number;
  text: string;
}

interface SeenInput {
  targetKey: string;
  text: string;
  triggerKey: string;
}

interface FileResult {
  key: string;
  /** null: the search failed. */
  files: string[] | null;
}

function displayName(candidate: InputCandidate): string {
  return `${candidate.trigger}${candidate.name}`;
}

function matchIn(label: string, query: string, offset: number): SuggestMatch | undefined {
  if (query === '') return undefined;
  const index = label.toLowerCase().indexOf(query.toLowerCase());
  return index < 0 ? undefined : { start: index + offset, length: query.length };
}

function orderedCandidates(list: readonly InputCandidate[], trigger: SuggestTrigger, query: string): InputCandidate[] {
  const eligible = list.filter((candidate) => {
    if (trigger === '/') return candidate.trigger === '/' || candidate.trigger === '$';
    if (trigger === '$') return candidate.trigger === '$';
    return candidate.trigger === '@' && candidate.kind === 'agent';
  });
  return rankCandidates(eligible, query, (a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]).slice(0, MAX_CANDIDATE_ROWS);
}

/**
 * The state of one suggestion popover: which word is being completed, the candidate/option stages, the highlighted row,
 * keyboard handling and the `@` file search. It chooses what to offer; displaying it is InputSuggest's job.
 */
export function useInputSuggest(options: UseInputSuggestOptions): InputSuggestView {
  const { text, caret, targetKey, enabled, candidates, status, searchFiles, findConversations, actions = NO_ACTIONS, onRunAction, onReplaceText, onSendOption, reload } = options;
  const trigger = suggestTriggerAt(text, caret);
  const triggerKey = trigger ? `${trigger.trigger}:${trigger.start}:${trigger.query}` : '';
  const [activeCandidate, setActiveCandidate] = useState<InputCandidate | null>(null);
  /** The value of the highlighted row: rows that arrive or change order leave the highlight on the same one. */
  const [selected, setSelected] = useState<string | null>(null);
  /** `selected` was gone to with the arrows: when that row is gone, no other one takes its place. */
  const [moved, setMoved] = useState(false);
  const [dismissed, setDismissed] = useState<Dismissed | null>(null);
  const [seen, setSeen] = useState<SeenInput>({ targetKey, text, triggerKey });
  // The text of a new target can arrive in a render after the target itself (the draft loads during render). Until
  // that render commits, every text seen under the new target is its initial text and stays dismissed.
  const committedTarget = useRef(targetKey);
  useLayoutEffect(() => {
    committedTarget.current = targetKey;
  }, [targetKey]);
  const inTargetSwitch = committedTarget.current !== targetKey;

  if (seen.targetKey !== targetKey) {
    setSeen({ targetKey, text, triggerKey });
    setActiveCandidate(null);
    setSelected(null);
    setDismissed(trigger ? { targetKey, start: trigger.start, text } : null);
  } else if (seen.text !== text || seen.triggerKey !== triggerKey) {
    setSeen({ targetKey, text, triggerKey });
    setSelected(null);
    if (activeCandidate) setActiveCandidate(null);
    if (inTargetSwitch) {
      setDismissed(trigger ? { targetKey, start: trigger.start, text } : null);
    } else if (dismissed && (dismissed.text !== text || dismissed.start !== (trigger?.start ?? -1))) {
      setDismissed(null);
    }
  }
  if (!enabled && activeCandidate) setActiveCandidate(null);

  const suppressed = dismissed !== null && dismissed.targetKey === targetKey && dismissed.text === text
    && trigger !== null && dismissed.start === trigger.start;
  const enabledTrigger = enabled && trigger !== null && !suppressed ? trigger : null;

  const searchKey = enabledTrigger?.trigger === '@' && enabledTrigger.query !== '' && searchFiles
    ? `${targetKey}:${enabledTrigger.start}:${enabledTrigger.query}` : null;
  const [fileResult, setFileResult] = useState<FileResult | null>(null);

  useEffect(() => {
    if (searchKey === null || !searchFiles) return;
    const query = enabledTrigger?.query ?? '';
    // The next word, a closed popover and leaving the screen give the request up, on the hub too.
    const abort = new AbortController();
    const timer = setTimeout(() => {
      searchFiles(query, abort.signal).then(
        (files) => { if (!abort.signal.aborted) setFileResult({ key: searchKey, files: files.slice(0, MAX_FILE_ROWS) }); },
        () => { if (!abort.signal.aborted) setFileResult({ key: searchKey, files: null }); },
      );
    }, FILE_DEBOUNCE_MS);
    return () => { clearTimeout(timer); abort.abort(); };
    // The word decides: `searchFiles` may be a new function at every render.
  }, [searchKey]);

  const loading = enabledTrigger !== null && status === 'loading';
  const files = searchKey !== null && fileResult?.key === searchKey && fileResult.files ? fileResult.files : [];
  const searchFailed = searchKey !== null && fileResult?.key === searchKey && fileResult.files === null;

  let stage: 'candidates' | 'options' = 'candidates';
  let optionTitle: string | undefined;
  let rows: SuggestRow[] = [];
  // Above what may still be on its way, so that the highlighted row does not move when that arrives.
  const conversationRows: SuggestRow[] = enabledTrigger?.trigger === '@' && findConversations
    ? findConversations(enabledTrigger.query).slice(0, MAX_CONVERSATION_ROWS).map((choice) => {
      const match = matchIn(choice.name, enabledTrigger.query, 0);
      return {
        value: `conversation:${choice.number}`,
        label: choice.name,
        description: choice.description,
        ...(choice.isNumbered ? {} : { hint: formatWindowId(choice.number) }),
        ...(match ? { match } : {}),
        section: 'conversation' as const,
        action: { kind: 'conversation', number: choice.number } as const,
      };
    })
    : [];
  let fetchedRows = 0;
  if (enabledTrigger !== null && activeCandidate?.options && activeCandidate.options.length > 0) {
    stage = 'options';
    optionTitle = displayName(activeCandidate);
    rows = activeCandidate.options.map((option, index) => ({
      value: `option:${index}:${option.value}`,
      label: option.label,
      ...(option.description ? { description: option.description } : {}),
      action: { kind: 'option', option } as const,
    }));
  } else if (enabledTrigger !== null) {
    // AZITO's own are there whether or not the agent's have been read; one of the same name replaces the agent's. They stand
    // first, so only a name that begins as written counts: a part of it must not take Enter from the agent's command.
    const azitoRows: SuggestRow[] = enabledTrigger.trigger !== '/' ? [] : actions.filter((action) => candidateMatchRank(action, enabledTrigger.query) === 0).map((composerAction) => {
      const match = matchIn(composerAction.name, enabledTrigger.query, 1);
      return {
        value: `azito:${composerAction.name}`,
        label: `/${composerAction.name}`,
        description: composerAction.description,
        ...(match ? { match } : {}),
        section: 'azito' as const,
        action: { kind: 'azito', composerAction } as const,
      };
    });
    const offered = status === 'loading' ? [] : orderedCandidates(candidates, enabledTrigger.trigger, enabledTrigger.query)
      .filter((candidate) => !(candidate.trigger === '/' && actions.some((action) => action.name === candidate.name)));
    const harnessRows: SuggestRow[] = offered.map((candidate) => ({
      value: `candidate:${candidate.trigger}:${candidate.kind}:${candidate.name}`,
      label: displayName(candidate),
      ...(candidate.description ? { description: candidate.description } : {}),
      ...(candidate.argumentHint ? { hint: candidate.argumentHint } : {}),
      ...(() => {
        const match = matchIn(candidate.name, enabledTrigger.query, 1);
        return match ? { match } : {};
      })(),
      section: candidate.kind,
      action: { kind: 'candidate', candidate } as const,
    }));
    const fileRows: SuggestRow[] = enabledTrigger.trigger === '@' ? files.map((path) => {
      const match = matchIn(path, enabledTrigger.query, 0);
      return {
        value: `file:${path}`,
        label: path,
        ...(match ? { match } : {}),
        section: 'file' as const,
        action: { kind: 'file', path } as const,
      };
    }) : [];
    rows = [...conversationRows, ...azitoRows, ...harnessRows, ...fileRows];
    fetchedRows = harnessRows.length + fileRows.length;
  }

  // A bare `@` is also plain writing: with nothing to offer for it, a harness that gave no candidates is not reported.
  const unavailable = enabledTrigger !== null && status === 'unavailable' && (enabledTrigger.trigger !== '@' || fetchedRows > 0);
  const fileSearchFailed = enabledTrigger !== null && status !== 'loading' && searchFailed;
  const notice: InputSuggestView['notice'] = stage === 'options' ? null : loading ? 'loading' : unavailable ? 'unavailable' : null;
  const open = enabledTrigger !== null && (stage === 'options' ? rows.length > 0 : loading || unavailable || rows.length > 0 || fileSearchFailed);
  // A number written out in full names that conversation: without a row for it, none is highlighted to begin with.
  const written = enabledTrigger?.trigger === '@' ? /^W-([0-9]+)$/i.exec(enabledTrigger.query)?.[1] : undefined;
  const first = written === undefined ? rows[0] : rows.find((row) => row.action.kind === 'conversation' && row.action.number === Number(written));
  const isMoved = moved && selected !== null;
  const active = isMoved || rows.some((row) => row.value === selected) ? selected : first?.value ?? null;
  if (active !== selected) setSelected(active);
  if (moved && selected === null) setMoved(false);
  /** -1: no row is highlighted. */
  const activeIndex = rows.findIndex((row) => row.value === active);

  const selectRow = (value: string): void => {
    const row = rows.find((item) => item.value === value);
    if (!row || !enabledTrigger) return;
    if (row.action.kind === 'option') {
      setActiveCandidate(null);
      setSelected(null);
      onSendOption(row.action.option.insert, wordForChoice(text, enabledTrigger, activeCandidate?.name ?? ''));
      return;
    }
    if (row.action.kind === 'azito') {
      const { composerAction } = row.action;
      onRunAction(composerAction, '', textWithoutWord(text, wordForChoice(text, enabledTrigger, composerAction.name)));
      return;
    }
    if (row.action.kind === 'candidate' && row.action.candidate.options && row.action.candidate.options.length > 0) {
      setActiveCandidate(row.action.candidate);
      setSelected(null);
      return;
    }
    const name = row.action.kind === 'candidate' ? row.action.candidate.name
      : row.action.kind === 'conversation' ? formatWindowId(row.action.number) : row.action.path;
    const insert = row.action.kind === 'candidate' ? row.action.candidate.insert : `@${name} `;
    const next = replaceSuggestWord(text, wordForChoice(text, enabledTrigger, name), insert);
    setActiveCandidate(null);
    setSelected(null);
    setDismissed({ targetKey, start: enabledTrigger.start, text: next.text });
    onReplaceText(next);
  };

  const dismiss = (): void => {
    setActiveCandidate(null);
    setSelected(null);
    if (trigger) setDismissed({ targetKey, start: trigger.start, text });
  };

  const stayClosedFor = (next: string): void => {
    setDismissed({ targetKey, start: suggestTriggerAt(next, next.length)?.start ?? -1, text: next });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!open) return false;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (stage === 'options' && activeCandidate) {
        setActiveCandidate(null);
        setSelected(null);
      } else {
        setActiveCandidate(null);
        setSelected(null);
        if (trigger) setDismissed({ targetKey, start: trigger.start, text });
      }
      return true;
    }
    if (rows.length === 0) return false;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelected(rows[Math.min(activeIndex + 1, rows.length - 1)].value);
      setMoved(true);
      return true;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelected(rows[activeIndex < 0 ? rows.length - 1 : Math.max(activeIndex - 1, 0)].value);
      setMoved(true);
      return true;
    }
    if (activeIndex >= 0 && (event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey))) {
      event.preventDefault();
      selectRow(rows[activeIndex].value);
      return true;
    }
    return false;
  };

  return {
    open,
    stage,
    ...(optionTitle ? { optionTitle } : {}),
    rows,
    highlight: activeIndex,
    ...(activeIndex >= 0 ? { activeValue: rows[activeIndex].value } : {}),
    notice,
    fileSearchFailed,
    onSelect: selectRow,
    onRetry: reload,
    onDismiss: dismiss,
    stayClosedFor,
    onKeyDown,
  };
}
