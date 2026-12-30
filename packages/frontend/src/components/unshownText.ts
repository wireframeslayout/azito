// Whether a drawing leaves some of its source out. Every character that is not a space has to be there, in the same order:
// on screen, or among the marks of the structure the drawing says it has used (see `literalMarkdown.ts`). Nothing is forgiven
// for the kind of character it is.
import { revealUnusual } from '../lib/unusualCharacters';

const markOf = (element: Element, name: string): string => decodeURIComponent(element.getAttribute(name) ?? '');

/** The text of a drawing with the marks put back where they were used; what the screen added of its own is left out. */
export function drawnText(node: Node): string {
  if (!(node instanceof Element)) return node.textContent ?? '';
  const inner = node.classList.contains('md-extra') ? '' : Array.from(node.childNodes, drawnText).join('');
  return `${markOf(node, 'data-before')}${inner}${markOf(node, 'data-after')}`;
}

/** `drawn`: see `drawnText`. In doubt the answer is true: a notice too many costs less than a text nobody saw. */
export function leavesTextOut(source: string, drawn: string): boolean {
  const all = revealUnusual(drawn).replace(/\s+/g, '');
  let from = 0;
  // One pass over the drawing: each run is looked for behind the one before.
  for (const run of revealUnusual(source.replace(/\r\n?/g, '\n')).split(/\s+/)) {
    const at = all.indexOf(run, from);
    if (at < 0) return true;
    from = at + run.length;
  }
  return false;
}
