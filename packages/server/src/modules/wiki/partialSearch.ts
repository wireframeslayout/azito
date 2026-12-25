// A whole sentence as a query holds no page word for word. It is cut into words (ASCII) and runs of two and three
// characters (Japanese, which has no spaces), and pages are ranked by how much of them they hold: rare pieces count more,
// long pages less. No dictionary is used.
import { normalizeText } from './textNormalize';

const ASCII_WORD = /[a-z0-9_@][a-z0-9_@./\\-]*[a-z0-9_@]/g;
const JAPANESE_RUN = /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}々ー]+/gu;
const HIRAGANA = /\p{Script=Hiragana}/u;
/** A run this long, or this many words, is a sentence rather than a few keywords. */
const SENTENCE_RUN = 6;
const SENTENCE_WORDS = 4;
const MAX_PIECES = 200;
/** A page that holds less than this share of the best page's score is not offered. */
const MIN_SHARE = 0.3;

export function isSentence(query: string): boolean {
  const text = normalizeText(query);
  return text.split(/\s+/).filter((w) => w !== '').length >= SENTENCE_WORDS
    || (text.match(JAPANESE_RUN) ?? []).some((run) => [...run].length >= SENTENCE_RUN);
}

/** Pieces that are mostly hiragana are particles and endings, which every page has. */
function japanesePieces(run: string): string[] {
  const chars = [...run];
  const pieces: string[] = [];
  for (let i = 0; i < chars.length; i++) {
    const two = chars.slice(i, i + 2);
    if (two.length === 2 && two.every((c) => !HIRAGANA.test(c))) pieces.push(two.join(''));
    const three = chars.slice(i, i + 3);
    if (three.length === 3 && three.filter((c) => !HIRAGANA.test(c)).length >= 2) pieces.push(three.join(''));
  }
  return pieces;
}

export function piecesOf(query: string): string[] {
  const text = normalizeText(query);
  const pieces = [...(text.match(ASCII_WORD) ?? []), ...(text.match(JAPANESE_RUN) ?? []).flatMap(japanesePieces)];
  return [...new Set(pieces)].slice(0, MAX_PIECES);
}

interface Text {
  title: string;
  body: string;
}

/** BM25 over the pieces, with a bonus for a piece in the title. Returns the pages worth offering, best first. */
export function rankPartial<T extends Text>(pages: T[], pieces: string[]): Array<{ page: T; score: number }> {
  const texts = pages.map((page) => ({ page, title: normalizeText(page.title), body: normalizeText(page.body) }));
  const average = texts.reduce((sum, t) => sum + t.body.length, 0) / Math.max(1, texts.length);
  const scores = texts.map(() => 0);
  for (const piece of pieces) {
    const counts = texts.map((t) => t.body.split(piece).length - 1 + (t.title.includes(piece) ? 1 : 0));
    const holding = counts.filter((n) => n > 0).length;
    if (holding === 0) continue;
    const rarity = Math.log(1 + (texts.length - holding + 0.5) / (holding + 0.5));
    texts.forEach((t, i) => {
      if (counts[i] === 0) return;
      const length = 1.2 * (0.25 + 0.75 * (t.body.length / Math.max(1, average)));
      scores[i] += rarity * (counts[i] * 2.2) / (counts[i] + length) + (t.title.includes(piece) ? rarity : 0);
    });
  }
  const best = Math.max(0, ...scores);
  return texts.map((t, i) => ({ page: t.page, score: scores[i] }))
    .filter((r) => r.score > 0 && r.score >= best * MIN_SHARE)
    .sort((a, b) => b.score - a.score);
}
