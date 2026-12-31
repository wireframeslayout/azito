// The controls the screen adds to drawn Markdown, after it has been sanitized: nothing in the text can make one.
import { splitUnusual } from '../lib/unusualCharacters';

export interface CodeCopy {
  label: string;
  /** Said beside the button of a block that holds what the eye cannot tell. */
  hiddenNote: string;
  /** `source` is the block as it was written; `block` is where it is drawn. */
  onCopy: (source: string, block: HTMLElement) => void;
}

export interface Checklist {
  /** The ticked tasks by their order in the text; null: as the text has them. */
  checked: number[] | null;
  onChange: (checked: number[]) => void;
}

/** Whether a block holds what the eye cannot tell. The line ends of Windows are not that. */
export const holdsUnseen = (source: string): boolean => splitUnusual(source.replace(/\r\n/g, '\n')).some((piece) => piece.code);

export function addCopyButtons(root: HTMLElement, nonce: string, codes: string[], words: CodeCopy, onCopy: CodeCopy['onCopy']): void {
  codes.forEach((source, index) => {
    const wrapper = root.querySelector<HTMLElement>(`.md-copy-${nonce}-${index}`);
    // A diagram that is drawn has no text to copy from.
    const block = wrapper?.querySelector('pre');
    if (!wrapper || !block) return;
    const bar = document.createElement('div');
    bar.className = 'md-copy-bar';
    if (holdsUnseen(source)) {
      const note = document.createElement('span');
      note.className = 'md-copy-hidden';
      note.textContent = words.hiddenNote;
      bar.append(note);
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'md-copy-button';
    button.textContent = words.label;
    button.addEventListener('click', () => onCopy(source, block));
    bar.append(button);
    wrapper.prepend(bar);
  });
}

/** What a box is named by: the words of its own item, without the items under it. */
function itemWords(item: HTMLElement): string {
  const own = item.cloneNode(true) as HTMLElement;
  own.querySelectorAll('ul, ol, .md-copy').forEach((under) => under.remove());
  return own.textContent!.trim();
}

/** Puts a box where each task was marked; `written` says which the text has ticked. */
export function addTaskBoxes(
  root: HTMLElement, nonce: string, written: boolean[], onChange: (checked: number[]) => void,
): { input: HTMLInputElement; written: boolean }[] {
  const boxes = written.flatMap((ticked, index) => {
    const place = root.querySelector<HTMLElement>(`.md-task-${nonce}-${index}`);
    if (!place) return [];
    const item = place.closest('li')!;
    // The words stand beside the number where the list is numbered.
    const words = place.closest<HTMLElement>('.md-item, li')!;
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'md-task-box';
    item.classList.add('md-task-item');
    // The box is small to the eye; on a phone its label is what a finger presses.
    const hit = document.createElement('label');
    hit.className = 'md-task-hit';
    hit.append(input);
    place.replaceWith(hit);
    // Read after the place gave way to the box: what stood there is not a word of the item.
    input.setAttribute('aria-label', itemWords(words));
    return [{ input, written: ticked }];
  });
  for (const { input } of boxes) {
    input.addEventListener('change', () => onChange(boxes.flatMap((box, index) => (box.input.checked ? [index] : []))));
  }
  return boxes;
}
