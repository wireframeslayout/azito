// `marked` reads what is inside a list with every tab made four spaces, so the text of a code block it gives is not always the
// one written. This reads the source once, from the top, for the lines of its code blocks, and takes them in that order for
// the blocks that are drawn. Where the two do not agree in every block, none is to be copied.

export interface CodeSource {
  /** The block's lines, to be drawn. */
  shown: string;
  /** The same with the line ends of the source, to be copied. */
  written: string;
}

/** What is left of a line once what holds it was taken off: the spaces left of a tab only partly taken, and the rest. */
interface Rest {
  pad: number;
  text: string;
}

const TAB = 4;
const textOf = ({ pad, text }: Rest) => ' '.repeat(pad) + text;
const isBlank = (rest: Rest) => rest.text.trim() === '';

/** The columns of space at the start. */
function indentOf({ pad, text }: Rest): number {
  return pad + [.../^[ \t]*/.exec(text)![0]].reduce((columns, char) => columns + (char === '\t' ? TAB : 1), 0);
}

/** Takes up to `columns` of space off the start. */
function strip({ pad, text }: Rest, columns: number): Rest {
  let left = columns - Math.min(pad, columns);
  let padded = Math.max(pad - columns, 0);
  let at = 0;
  while (left > 0 && (text[at] === ' ' || text[at] === '\t')) {
    const width = text[at] === '\t' ? TAB : 1;
    if (width > left) padded += width - left;
    left -= width;
    at += 1;
  }
  return { pad: padded, text: text.slice(at) };
}

const FENCE = /^(`{3,}(?=[^`]*$)|~{3,})/;
const MARKER = /^([-+*]|\d{1,9}[.)])(?=[ \t]|$)/;
const BREAK = /^([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const OTHER_BLOCK = /^(?:#{1,6}(?:[ \t]|$)|(?:=+|-+)[ \t]*$|\|)/;
const BLOCK_TAGS = 'address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|'
  + 'fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|'
  + 'meta|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul';
/** How a block of HTML starts, and the line that ends it; a null end is a blank line. */
const HTML: [start: RegExp, end: RegExp | null][] = [
  [/^<(?:script|pre|style|textarea)(?=[\s>]|$)/i, /<\/(?:script|pre|style|textarea)>/i],
  [/^<!--/, /-->/],
  [/^<\?/, /\?>/],
  [/^<!\[CDATA\[/, /\]\]>/],
  [/^<![a-z]/i, />/],
  [new RegExp(`^</?(?:${BLOCK_TAGS})(?=[\\s/>]|$)`, 'i'), null],
];
/** A tag alone on its line also starts a block, but not in the middle of a paragraph. */
const LONE_TAG = /^<\/?[a-z][\w-]*(?:\s[^<>]*)?\/?>[ \t]*$/i;

type Container = { quote: true } | { quote: false; columns: number };
type Open =
  | { kind: 'fence'; mark: string; indent: number; lines: string[] }
  | { kind: 'indented'; lines: string[] }
  | { kind: 'html'; end: RegExp | null }
  | null;

/** What is left of a line inside the quotes and items it still belongs to, and how many of them that is. */
function continued(line: Rest, containers: Container[]): { rest: Rest; held: number } {
  let rest = line;
  let held = 0;
  for (const container of containers) {
    if (container.quote) {
      const inner = strip(rest, 3);
      if (!inner.text.startsWith('>')) break;
      rest = strip({ pad: inner.pad, text: inner.text.slice(1) }, 1);
    } else {
      if (!isBlank(rest) && indentOf(rest) < container.columns) break;
      rest = strip(rest, container.columns);
    }
    held += 1;
  }
  return { rest, held };
}

/** Whether a line starts no block of its own: it may then go on a paragraph without the marks of what holds that. */
const isPlain = (start: string) => start.trim() !== '' && !start.startsWith('>')
  && ![FENCE, MARKER, OTHER_BLOCK, BREAK, ...HTML.map(([begins]) => begins)].some((begins) => begins.test(start));

/** The quotes and items a line opens, one inside the other, and what is left of it inside them. */
function opening(line: Rest, afterParagraph: boolean): { rest: Rest; containers: Container[] } {
  const containers: Container[] = [];
  let rest = line;
  while (indentOf(rest) < TAB) {
    const indent = indentOf(rest);
    const inner = strip(rest, indent);
    if (inner.text.startsWith('>')) {
      containers.push({ quote: true });
      rest = strip({ pad: 0, text: inner.text.slice(1) }, 1);
      continue;
    }
    const marker = MARKER.exec(inner.text)?.[1];
    if (!marker || BREAK.test(inner.text)) break;
    const after = { pad: 0, text: inner.text.slice(marker.length) };
    // An empty item, or a number other than 1, does not end a paragraph.
    if (afterParagraph && containers.length === 0 && (isBlank(after) || (/\d/.test(marker) && !/^1\D/.test(marker)))) break;
    const space = indentOf(after);
    const taken = isBlank(after) || space > TAB ? 1 : space;
    containers.push({ quote: false, columns: indent + marker.length + taken });
    rest = strip(after, taken);
  }
  return { rest, containers };
}

/** The code blocks of a source, in the order they stand in it: the written lines of each. */
function blocksOf(lines: string[]): { lines: string[]; from: number }[] {
  const blocks: { lines: string[]; from: number }[] = [];
  let containers: Container[] = [];
  let open: Open = null;
  let openedAt = 0;
  let paragraph = false;
  const close = () => {
    if (open?.kind === 'fence' || open?.kind === 'indented') blocks.push({ lines: open.lines, from: openedAt });
    open = null;
  };

  lines.forEach((line, at) => {
    let { rest, held } = continued({ pad: 0, text: line }, containers);
    if (held < containers.length) {
      const start = strip(rest, 3).text;
      // A line of a paragraph may leave out what holds it.
      if (paragraph && !open && isPlain(start)) return;
      close();
      containers = containers.slice(0, held);
      paragraph = false;
    }

    if (open?.kind === 'fence') {
      const end = strip(rest, 3).text.trimEnd();
      if (indentOf(rest) < TAB && end.startsWith(open.mark) && end === end[0]!.repeat(end.length)) return close();
      // `marked` takes the fence's own indentation off a line that has it all, and only for a fence of backticks.
      const takes = open.mark.startsWith('`') && indentOf(rest) >= open.indent;
      open.lines.push(textOf(takes ? strip(rest, open.indent) : rest));
      return;
    }
    if (open?.kind === 'html') {
      if (open.end ? open.end.test(rest.text) : isBlank(rest)) open = null;
      return;
    }
    if (open?.kind === 'indented') {
      if (isBlank(rest) || indentOf(rest) >= TAB) {
        open.lines.push(textOf(strip(rest, TAB)));
        return;
      }
      close();
    }

    const opened = opening(rest, paragraph);
    containers.push(...opened.containers);
    if (opened.containers.length > 0) paragraph = false;
    rest = opened.rest;

    if (isBlank(rest)) {
      paragraph = false;
      return;
    }
    const indent = indentOf(rest);
    if (indent >= TAB) {
      if (paragraph) return;
      open = { kind: 'indented', lines: [textOf(strip(rest, TAB))] };
      openedAt = at;
      return;
    }
    const start = strip(rest, indent).text;
    const fence = FENCE.exec(start)?.[1];
    if (fence) {
      open = { kind: 'fence', mark: fence, indent, lines: [] };
      openedAt = at + 1;
      paragraph = false;
      return;
    }
    const html = HTML.find(([begins]) => begins.test(start)) ?? (!paragraph && LONE_TAG.test(start) ? [LONE_TAG, null] as const : undefined);
    if (html) {
      const end = html[1];
      if (!end?.test(start)) open = { kind: 'html', end };
      paragraph = false;
      return;
    }
    paragraph = !OTHER_BLOCK.test(start) && !BREAK.test(start);
  });
  close();
  return blocks;
}

const spaced = (text: string) => text.replace(/\t/g, ' '.repeat(TAB));

/**
 * The sources of the code blocks `marked` read from `content`, given in the order they stand in it. Null unless each one is
 * found in its turn: then no block of this text is to be copied, rather than one of them with another's words.
 */
export function codeSources(content: string, tokens: { text: string }[]): CodeSource[] | null {
  // Lines at the even places, their ends between them.
  const parts = content.split(/(\r\n|\r|\n)/);
  const blocks = blocksOf(parts.filter((_part, index) => index % 2 === 0));
  if (blocks.length !== tokens.length) return null;
  const sources: CodeSource[] = [];
  for (const [index, { text }] of tokens.entries()) {
    const { lines, from } = blocks[index]!;
    const wanted = text === '' ? [] : text.split('\n');
    const found = lines.slice(0, wanted.length);
    const agrees = found.length === wanted.length && found.every((line, at) => spaced(line) === spaced(wanted[at]!))
      && lines.slice(wanted.length).every((line) => line.trim() === '');
    if (!agrees) return null;
    const written = found.map((line, at) => (at === 0 ? line : parts[(from + at) * 2 - 1] + line)).join('');
    sources.push({ shown: found.join('\n'), written });
  }
  return sources;
}
