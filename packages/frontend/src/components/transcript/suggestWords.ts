import type { RouteResponse } from '@azito/contract';
import { mentionAt } from '../../lib/fileMention';

export type InputCandidate = RouteResponse<'GET /api/input-candidates'>['candidates'][number];
export type InputCandidateOption = NonNullable<InputCandidate['options']>[number];
export type SuggestTrigger = '/' | '$' | '@';

/**
 * What was typed up to the caret that asks for candidates. `end` is the caret: text after it is never part of the word, as a
 * sentence without spaces (Japanese) may follow at once and would be replaced with it.
 */
export interface SuggestTriggerContext {
  trigger: SuggestTrigger;
  start: number;
  end: number;
  query: string;
}

export interface TextReplacement {
  text: string;
  caret: number;
}

/** The trigger word at the caret, or null. `/` counts only at the start of the text, `$` / `@` only at the start of a word. */
export function suggestTriggerAt(text: string, caret: number): SuggestTriggerContext | null {
  const at = Math.min(Math.max(caret, 0), text.length);
  if (text[0] === '/' && at >= 1 && !/\s/.test(text.slice(0, at))) return { trigger: '/', start: 0, end: at, query: text.slice(1, at) };
  if (at < 1) return null;
  const dollar = /(?:^|\s)\$([^\s$]*)$/.exec(text.slice(0, at));
  if (dollar) {
    const start = at - dollar[1].length - 1;
    return { trigger: '$', start, end: at, query: dollar[1] };
  }
  const mention = mentionAt(text, at);
  if (mention) return { trigger: '@', start: mention.start, end: at, query: mention.query };
  return null;
}

export interface RankableCandidate {
  name: string;
  aliases?: readonly string[];
}

/** 0: a name or alias starts with the query; 1: one contains it; null: no match. Case is ignored. */
export function candidateMatchRank(candidate: RankableCandidate, query: string): 0 | 1 | null {
  const q = query.toLowerCase();
  const terms = [candidate.name, ...(candidate.aliases ?? [])].map((term) => term.toLowerCase());
  if (terms.some((term) => term.startsWith(q))) return 0;
  if (terms.some((term) => term.includes(q))) return 1;
  return null;
}

/** Prefix matches before partial ones; equal ranks keep the order they came in (or the tie-break's). Descriptions are not searched. */
export function rankCandidates<T extends RankableCandidate>(
  candidates: readonly T[],
  query: string,
  tieBreak?: (a: T, b: T) => number,
): T[] {
  const ranked: Array<{ candidate: T; rank: 0 | 1; index: number }> = [];
  candidates.forEach((candidate, index) => {
    const rank = candidateMatchRank(candidate, query);
    if (rank !== null) ranked.push({ candidate, rank, index });
  });
  ranked.sort((a, b) => a.rank - b.rank || (tieBreak ? tieBreak(a.candidate, b.candidate) : 0) || a.index - b.index);
  return ranked.map((entry) => entry.candidate);
}

/**
 * The word to replace when `name` is chosen: with the caret inside a half-written name (`/comp|act`), the letters after the caret
 * belong to it. Only letters that go on spelling `name`, up to the end of that run; anything else there is the user's own text.
 */
export function wordForChoice(text: string, word: SuggestTriggerContext, name: string): Pick<SuggestTriggerContext, 'start' | 'end'> {
  const found = name.toLowerCase().indexOf(word.query.toLowerCase());
  const written = /^[\w.:/-]+/.exec(text.slice(word.end))?.[0];
  if (found < 0 || !written) return word;
  const remaining = name.slice(found + word.query.length).toLowerCase();
  return remaining.startsWith(written.toLowerCase()) ? { start: word.start, end: word.end + written.length } : word;
}

/** What stays in the input when a command is sent by itself: all but the command and the white space that set it apart. */
export function textWithoutWord(text: string, word: Pick<SuggestTriggerContext, 'start' | 'end'>): string {
  const rest = text.slice(0, word.start) + text.slice(word.end).replace(/^(?:[ \t]*\r?\n|[ \t]+)/, '');
  return rest.trim() === '' ? '' : rest;
}

/** Replaces the trigger word with `insert`, keeping the text before and after and returning where the caret goes. */
export function replaceSuggestWord(text: string, word: Pick<SuggestTriggerContext, 'start' | 'end'>, insert: string): TextReplacement {
  const after = text.slice(word.end);
  const rest = /\s$/.test(insert) ? after.replace(/^ /, '') : after;
  return { text: text.slice(0, word.start) + insert + rest, caret: word.start + insert.length };
}
