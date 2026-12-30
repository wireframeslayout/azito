// The drawing of a text somebody is about to act on: what is written is what is shown. Markdown is read only for the structure
// that makes it easier to read (headings, lists, tables, fences, links, and emphasis that cannot be taken for anything else);
// backslashes, character references, numbers and HTML stand as they were written.
//
// Each mark of that structure that is not drawn is handed on beside the element it made (`data-before`, `data-after`), so that
// the drawing can be compared with the source character for character (`unshownText.ts`).

import { Marked, type Tokens } from 'marked';
import { isNumericCell } from './markdownCells';
import { codeSources } from './markdownCodeSource';

/** Deeper than anyone writes: a drawing of more would stall the tab. */
const QUOTE_DEPTH_MAX = 50;

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const wellFormed = (text: string) => text.replace(/\p{Cs}/gu, '\ufffd');

/** An attribute that carries written text through the sanitizer, encoded so that it is not taken for an address. */
const carried = (name: string, value: string) => (value ? ` data-${name}="${encodeURIComponent(wellFormed(value))}"` : '');
const marks = (before: string, after = '') => carried('before', before) + carried('after', after);

const addressOf = (href: string) => escapeHtml(encodeURI(wellFormed(href)).replace(/%25/g, '%'));

/** A row of a table cut the way `marked` cuts it: a `|` behind an odd number of backslashes is a character of its cell. */
function cellsOf(row: string): string[] {
  const cells = row.replace(/\|/g, (_bar, at: number, all: string) => {
    let escaped = false;
    for (let before = at - 1; before >= 0 && all[before] === '\\'; before -= 1) escaped = !escaped;
    return escaped ? '|' : ' |';
  }).split(/ \|/);
  if (!cells[0].trim()) cells.shift();
  if (cells.length > 0 && !cells.at(-1)!.trim()) cells.pop();
  return cells.map((cell) => cell.trim().replace(/\\\|/g, '|'));
}

/** What stands around emphasis that is read as such: an end of the line, a space, or Japanese. */
const CLEAR = /[\s\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Han}\u3000-\u303f\u30fc\uff00-\uff65]/u;
const clear = (char: string) => char === '' || CLEAR.test(char);

const EMPHASIS = /^(\*\*\*|\*\*|\*|~~)(?![\s*~])([\s\S]*?(?<![\s*~]))\1(?![*~])/;
const EMPHASIS_TAGS: Record<string, string[]> = { '***': ['strong', 'em'], '**': ['strong'], '*': ['em'], '~~': ['del'] };

/**
 * How a link or an image was written: the address, and the marks around the label and the address. `open` is null where the
 * address is not written at the link.
 */
function written(raw: string, label: string, href: string, image: boolean): { to: string; before: string; after: string; open: string | null; close: string } {
  const start = image ? '![' : '[';
  if (raw.startsWith(start) && raw.endsWith(')')) {
    const tail = raw.slice(raw.lastIndexOf('](') + 2, -1).trim();
    const angled = tail.startsWith('<');
    const to = angled ? tail.slice(1, tail.indexOf('>')) : tail.split(/\s+/)[0];
    return { to, before: start, after: '', open: angled ? '](<' : '](', close: angled ? '>)' : ')' };
  }
  if (raw.startsWith(start)) return { to: href, before: start, after: raw.endsWith('][]') ? '][]' : ']', open: null, close: '' };
  if (raw.startsWith('<')) return { to: raw.slice(1, -1), before: '<', after: '>', open: null, close: '' };
  return { to: label, before: '', after: '', open: null, close: '' };
}

const linkData = ({ to, before, after, open, close }: ReturnType<typeof written>) => (
  carried('to', to) + marks(before, after) + carried('open', open ?? '') + carried('close', close)
);

/** Where the screen adds controls of its own. `nonce` is in the class of each place, so that no text can name one. */
export interface Marks {
  nonce: string;
  copy: boolean;
  tasks: boolean;
}

export interface LiteralDrawing {
  /** The text of each marked code block as it was written, and whether each marked task was ticked. */
  codes: string[];
  tasks: boolean[];
  html: string;
  /** The source with the line marks of its quotes taken off, as the quotes are drawn. */
  source: string;
}

const unindented = (text: string) => text.replace(/^[ \t]+/gm, '').trimEnd();

/** Throws for a text too deeply nested to draw. */
export function buildLiteralHtml(content: string, controls?: Marks): LiteralDrawing {
  if (new RegExp(`^(?:[ \\t]*>){${QUOTE_DEPTH_MAX},}`, 'm').test(content)) throw new RangeError('quoted too deeply');
  /** What a structure wrote on every line of its own, and the text it drew from. */
  const drawnFrom: [string, string][] = [];
  const codes: string[] = [];
  const tasks: boolean[] = [];
  const sourceOf = controls?.copy ? codeSources(content) : null;
  const literal = new Marked();
  literal.use({
    tokenizer: {
      // Read by the extension below, and nowhere else.
      emStrong: () => undefined,
      del: () => undefined,
      // A backslash is a character like any other.
      escape: () => undefined,
      br: (src: string) => (src.startsWith('\\') ? undefined : false),
    },
    extensions: [{
      name: 'clearEmphasis',
      level: 'inline',
      tokenizer(src, tokens) {
        const found = EMPHASIS.exec(src);
        const last = (tokens as { raw: string }[]).at(-1)?.raw ?? '';
        if (!found || !clear(last.slice(-1)) || !clear(src.charAt(found[0].length))) return undefined;
        return { type: 'clearEmphasis', raw: found[0], mark: found[1], tokens: this.lexer.inlineTokens(found[2]) };
      },
      renderer(token) {
        const tags = EMPHASIS_TAGS[token.mark as string];
        const inner = this.parser.parseInline(token.tokens!);
        const [outer, within] = tags;
        const drawn = within ? `<${within}>${inner}</${within}>` : inner;
        return `<${outer}${marks(token.mark as string, token.mark as string)}>${drawn}</${outer}>`;
      },
    }],
    renderer: {
      html: ({ text, block }: Tokens.HTML | Tokens.Tag) => (block ? `<pre class="md-raw">${escapeHtml(text)}</pre>` : escapeHtml(text)),
      text(token: Tokens.Text | Tokens.Escape) {
        return 'tokens' in token && token.tokens ? this.parser.parseInline(token.tokens) : escapeHtml(token.text);
      },
      code(token: Tokens.Code) {
        const { raw, lang } = token;
        // Inside a list `marked` rewrites tabs: a block to be copied is drawn from the source.
        const source = sourceOf?.(token);
        const text = source?.shown ?? token.text;
        const fenced = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(raw);
        const [, fence = '', about = ''] = fenced ?? [];
        const closing = fence && new RegExp(`\\n {0,3}(${fence[0]}{${fence.length},})[ \\t]*\\n*$`).exec(raw)?.[1];
        const language = lang?.trim().split(/\s+/)[0];
        // What follows the fence is said above the block: Markdown draws none of it.
        const label = about.trim() ? `<div class="md-code-lang">${escapeHtml(about.trim())}</div>` : '';
        const code = `<pre><code${language ? ` class="language-${escapeHtml(language)}"` : ''}>${escapeHtml(text)}</code></pre>`;
        const block = `<div${marks(fence, closing || '')}>${label}${code}</div>\n`;
        return source ? `<div class="md-copy md-copy-${controls!.nonce}-${codes.push(source.written) - 1}">${block}</div>\n` : block;
      },
      codespan({ raw, text }: Tokens.Codespan) {
        const ticks = /^`*/.exec(raw)![0];
        return `<code${marks(ticks, ticks)}>${escapeHtml(text)}</code>`;
      },
      blockquote({ raw, text, tokens }: Tokens.Blockquote) {
        drawnFrom.push([raw, text]);
        return `<blockquote>\n${this.parser.parse(tokens)}</blockquote>\n`;
      },
      heading({ raw, tokens, depth }: Tokens.Heading) {
        const hashes = /^ {0,3}(#{1,6})/.exec(raw)?.[1];
        const after = hashes ? /[ \t](#+)[ \t]*\n*$/.exec(raw)?.[1] : raw.trimEnd().split('\n').at(-1)!.trim();
        return `<h${depth}${marks(hashes ?? '', after)}>${this.parser.parseInline(tokens)}</h${depth}>\n`;
      },
      hr: ({ raw }: Tokens.Hr) => `<hr${marks(raw.trim())}>\n`,
      list(token: Tokens.List) {
        const items = token.items.map((item) => this.listitem(item)).join('');
        return token.ordered ? `<ol class="md-written">\n${items}</ol>\n` : `<ul>\n${items}</ul>\n`;
      },
      listitem(item: Tokens.ListItem) {
        const marker = /^\s*([-+*]|\d{1,9}[.)])/.exec(item.raw)![1];
        const inner = this.parser.parse(item.tokens);
        // A number is drawn as it was written: a list would count on from its first one.
        return /\d/.test(marker)
          ? `<li><span class="md-num">${marker}</span><div class="md-item">${inner}</div></li>\n`
          : `<li${marks(marker)}>${inner}</li>\n`;
      },
      checkbox({ raw, checked }: Tokens.Checkbox) {
        const place = controls?.tasks ? ` md-task-${controls.nonce}-${tasks.push(checked) - 1}` : '';
        return `<span class="md-extra${place}"${marks(raw.trim())}>${checked ? '☑' : '☐'} </span>`;
      },
      table({ raw, header, rows, align }: Tokens.Table) {
        const [head, alignment, ...body] = raw.trim().split('\n');
        drawnFrom.push([raw, raw.replace(/\\\|/g, '|')]);
        const numeric = header.map((_, column) => !align[column] && rows.length > 0 && rows.every((row) => isNumericCell(row[column].text)));
        const draw = (tag: 'th' | 'td', cells: Tokens.TableCell[], line: string): string => {
          const source = cellsOf(line);
          const leads = line.trim().startsWith('|');
          const trails = line.trim().length > 1 && line.trim().endsWith('|');
          // Cells beyond the columns are dropped by Markdown: they stand in their row, as written.
          return Array.from({ length: Math.max(cells.length, source.length) }, (_, column) => {
            const inner = column < cells.length ? this.parser.parseInline(cells[column].tokens) : escapeHtml(source[column]);
            const before = column < source.length && (column > 0 || leads) ? '|' : '';
            const after = trails && column === source.length - 1 ? '|' : '';
            const kind = column >= cells.length ? 'md-beyond' : numeric[column] ? 'md-numeric' : '';
            const side = align[column] ? ` align="${align[column]}"` : '';
            return `<${tag}${kind ? ` class="${kind}"` : ''}${side}${marks(before, after)}>${inner}</${tag}>`;
          }).join('');
        };
        const lines = rows.map((row, index) => `<tr>${draw('td', row, body[index] ?? '')}</tr>`).join('\n');
        return `<div class="md-table-wrap"><table><thead><tr${marks('', alignment.trim())}>${draw('th', header, head)}</tr></thead>`
          + `<tbody>${lines}</tbody></table></div>\n`;
      },
      link({ raw, text, href, tokens }: Tokens.Link) {
        return `<a href="${addressOf(href)}"${linkData(written(raw, text, href, false))}>${this.parser.parseInline(tokens)}</a>`;
      },
      image({ raw, text, href }: Tokens.Image) {
        return `<img src="${addressOf(href)}" alt="${escapeHtml(text)}"${linkData(written(raw, text, href, true))}>`;
      },
    },
  });
  const html = literal.parse(content, { async: false });
  let source = unindented(content.replace(/\r\n?/g, '\n'));
  // In the order they were drawn, an outer quote before the ones inside it.
  for (const [raw, text] of drawnFrom) source = source.replace(unindented(raw), () => unindented(text));
  return { html, source, codes, tasks };
}
