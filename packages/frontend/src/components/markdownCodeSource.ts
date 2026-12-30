// `marked` reads what is inside a list with every tab made four spaces, so the text of a code block it gives is not always the
// one written. This takes the block's lines from the source again. It changes nothing of how Markdown is read.

export interface CodeSource {
  /** The block's lines, to be drawn. */
  shown: string;
  /** The same with the line ends of the source, to be copied. */
  written: string;
}

/** What may stand before a line of a block: indentation, quote marks and the markers of list items. */
const BEFORE = /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t>]+)*/;

const spaced = (text: string) => text.replace(/\t/g, '    ');

/** What of a source line is `line` of a block; null where it is not that line. */
function lineIn(source: string, line: string, indented: boolean): string | null {
  const before = BEFORE.exec(source)![0].length;
  for (let at = Math.max(0, source.length - line.length); at <= Math.min(source.length, before); at += 1) {
    const tail = source.slice(at);
    const read = [tail, spaced(tail)].find((candidate) => line.endsWith(candidate));
    if (read === undefined) continue;
    const prefix = source.slice(0, at);
    const left = line.slice(0, line.length - read.length);
    // A tab only partly taken as indentation leaves spaces of it.
    if (left && !(/^ {1,3}$/.test(left) && prefix.endsWith('\t'))) continue;
    if (BEFORE.exec(prefix)![0] !== prefix || (indented && !spaced(prefix).includes('    '))) continue;
    return left + tail;
  }
  return null;
}

interface CodeToken {
  text: string;
  raw: string;
  codeBlockStyle?: 'indented';
}

/**
 * To be asked for each code block of `content`, in the order they are drawn. Null where the block is not found and the text
 * `marked` gives may differ from the one written: it is then not to be copied.
 */
export function codeSources(content: string): (token: CodeToken) => CodeSource | null {
  // Lines at the even places, their ends between them.
  const parts = content.split(/(\r\n|\r|\n)/);
  const count = (parts.length + 1) / 2;
  let from = 0;
  return ({ text, raw, codeBlockStyle }) => {
    if (text === '') return { shown: '', written: '' };
    const lines = text.split('\n');
    const indented = codeBlockStyle === 'indented';
    const fence = indented ? '' : /`{3,}|~{3,}/.exec(raw)![0];
    for (let start = from; start + lines.length <= count; start += 1) {
      if (!indented && !parts[(start - 1) * 2]?.includes(fence)) continue;
      const found: string[] = [];
      for (const line of lines) {
        const taken = lineIn(parts[(start + found.length) * 2]!, line, indented);
        if (taken === null) break;
        found.push(taken);
      }
      if (found.length < lines.length) continue;
      from = start + lines.length;
      const written = found.map((line, index) => (index === 0 ? line : parts[(start + index) * 2 - 1] + line)).join('');
      return { shown: found.join('\n'), written };
    }
    return content.includes('\t') ? null : { shown: text, written: text };
  };
}
