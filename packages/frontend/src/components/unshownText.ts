// Whether a drawing of Markdown leaves some of its text out. Judged on what is drawn, not by the ways of writing that are known
// to drop text: every run of letters and digits of the source has to be on screen, in the same order.
import { revealUnusual } from '../lib/unusualCharacters';

const runsOf = (text: string): string[] => text.match(/[\p{L}\p{N}]+/gu) ?? [];

/** Where a line's content begins: behind any quote marks. */
const LINE = String.raw`^((?:[ \t]*>)*[ \t]*`;

/** What Markdown's rules draw as something else than the characters written, taken out or put as it is drawn. */
function asDrawn(source: string): string {
  const decoder = document.createElement('textarea');
  const written = source
    .replace(/\r\n?/g, '\n')
    // A task's box, and the number of an ordered list: both are drawn by the screen.
    .replace(new RegExp(`${LINE}(?:(?:[-*+]|\\d{1,9}[.)])[ \\t]+))\\[[ xX]\\](?=[ \\t])`, 'gm'), '$1')
    .replace(new RegExp(`${LINE}(?:[-*+][ \\t]+)?)\\d{1,9}[.)](?=[ \\t]|$)`, 'gm'), '$1')
    // A link whose words are its address shows it once.
    .replace(/\[([^\]\n]*)\]\(\1\)/g, '$1')
    .replace(/&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);/gi, (reference) => {
      decoder.innerHTML = reference;
      return decoder.value;
    });
  return revealUnusual(written);
}

/** `shown`: the text of the drawing. In doubt the answer is true: a notice too many costs less than a text nobody saw. */
export function leavesTextOut(source: string, shown: string): boolean {
  const drawn = runsOf(shown).join(' ');
  let from = 0;
  // One pass over the drawing: each run is looked for behind the one before.
  for (const run of runsOf(asDrawn(source))) {
    const at = drawn.indexOf(run, from);
    if (at < 0) return true;
    from = at + run.length;
  }
  return false;
}
