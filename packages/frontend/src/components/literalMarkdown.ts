// The drawing of a text somebody is about to act on: what is written is what is shown. Markdown is read only for headings,
// lists, tables, code, quotes, rules, `**bold**` and the plainest link; everything else stands as the characters it is.
//
// Each mark of that structure that is not drawn is handed on beside the element it made (`data-before`, `data-after`), so that
// the drawing can be compared with the source character for character (`unshownText.ts`).

import { Lexer, Marked, type Tokens } from 'marked';
import { isNumericCell } from './markdownCells';
import { codeSources, type CodeSource } from './markdownCodeSource';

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

/** What may stand before and after bold text: an end of the line, a space, Japanese, or the few marks that open or close. */
const JAPANESE = String.raw`\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Han}ー、。`;
const OPENS = new RegExp(`^$|[\\s${JAPANESE}(「]`, 'u');
const CLOSES = new RegExp(`^$|[\\s${JAPANESE}:,.)」]`, 'u');

/** Bold, whose words begin and end with a letter or a number: a `*` of a command or a formula is not one of its marks. */
const BOLD = /^\*\*(?=[\p{L}\p{N}])([\s\S]*?[\p{L}\p{N}])\*\*(?!\*)/u;

/** A link in its plainest form: a label without brackets, and an address without spaces, quotes or brackets. */
const LINK = /^\[([^[\]\\\n]+)\]\(([^\s"'()[\]<>\\]+)\)/;
/** A `[` right behind one of these is an index (`x[1](1)`) or an image, not a link. */
const NOT_BEFORE_A_LINK = /[\p{sc=Latin}\p{N}!]/u;

/** Text with its line ends kept: two commands on two lines must not read as one. */
const lines = (text: string) => escapeHtml(text).replace(/\n/g, '<br>\n');

/** The last character drawn before what is being read; empty at the start. */
const lastOf = (tokens: unknown) => ((tokens as { raw: string }[]).at(-1)?.raw ?? '').slice(-1);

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
  /** The source of each code block that may be copied. */
  const sources = new Map<Tokens.Code, CodeSource>();
  const literal = new Marked();
  literal.use({
    // None of these is read: what they would have taken stands as it was written.
    tokenizer: {
      emStrong: () => undefined,
      del: () => undefined,
      escape: () => undefined,
      link: () => undefined,
      reflink: () => undefined,
      autolink: () => undefined,
      url: () => undefined,
      def: () => undefined,
      br: (src: string) => (src.startsWith('\\') ? undefined : false),
    },
    extensions: [{
      name: 'bold',
      level: 'inline',
      tokenizer(src, tokens) {
        const found = BOLD.exec(src);
        if (!found || !OPENS.test(lastOf(tokens)) || !CLOSES.test(src.charAt(found[0].length))) return undefined;
        return { type: 'bold', raw: found[0], tokens: this.lexer.inlineTokens(found[1]) };
      },
      renderer(token) {
        return `<strong${marks('**', '**')}>${this.parser.parseInline(token.tokens!)}</strong>`;
      },
    }, {
      name: 'plainLink',
      level: 'inline',
      tokenizer(src, tokens) {
        const found = LINK.exec(src);
        if (!found || !found[1].trim() || NOT_BEFORE_A_LINK.test(lastOf(tokens))) return undefined;
        const [raw, label, address] = found;
        // Only where `marked` itself reads the same link to the same address.
        const [read] = Lexer.lexInline(raw);
        if (read.type !== 'link' || read.raw !== raw || read.href !== address) return undefined;
        return { type: 'plainLink', raw, address, tokens: this.lexer.inlineTokens(label) };
      },
      renderer(token) {
        const address = token.address as string;
        return `<a href="${addressOf(address)}"${carried('to', address)}${marks('[')}>${this.parser.parseInline(token.tokens!)}</a>`;
      },
    }],
    renderer: {
      html({ raw, text, block }: Tokens.HTML | Tokens.Tag) {
        if (!block) return lines(text);
        drawnFrom.push([raw, raw]);
        return `<pre class="md-raw">${escapeHtml(text)}</pre>`;
      },
      text(token: Tokens.Text | Tokens.Escape) {
        return 'tokens' in token && token.tokens ? this.parser.parseInline(token.tokens) : lines(token.text);
      },
      code(token: Tokens.Code) {
        const { raw, lang } = token;
        drawnFrom.push([raw, raw]);
        // Inside a list `marked` rewrites tabs: a block to be copied is drawn from the source.
        const source = sources.get(token);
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
      codespan({ raw }: Tokens.Codespan) {
        const ticks = /^`*/.exec(raw)![0];
        // `marked` makes one line of it; the one space it takes off each side is taken off here.
        const inner = raw.slice(ticks.length, -ticks.length);
        const code = /^ [\s\S]*\S[\s\S]* $/.test(inner) ? inner.slice(1, -1) : inner;
        return `<code${marks(ticks, ticks)}>${lines(code)}</code>`;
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
        // Only the backslash that makes a `|` a character of its cell is not drawn.
        drawnFrom.push([raw, raw.replace(/(?<!\\)((?:\\\\)*)\\\|/g, '$1|')]);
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
    },
  });
  const read = literal.lexer(content);
  if (controls?.copy) {
    const blocks: Tokens.Code[] = [];
    let isFencedInHtml = false;
    literal.walkTokens(read, (token) => {
      if (token.type === 'code') blocks.push(token as Tokens.Code);
      if (token.type === 'html' && /^[ \t>]*(?:```|~~~)/m.test(token.raw)) isFencedInHtml = true;
    });
    // What looks like a code block inside HTML could be taken for one that is drawn: then nothing is offered to be copied.
    if (!isFencedInHtml) codeSources(content, blocks)?.forEach((found, index) => sources.set(blocks[index]!, found));
  }
  const html = literal.parser(read);
  // `marked` gives what is in a list with its tabs made spaces: the two are compared as the same.
  const spaced = (text: string) => unindented(text).replace(/\t/g, '    ');
  let source = spaced(content.replace(/\r\n?/g, '\n'));
  // In the order they were drawn (an outer quote before what is inside it), each looked for behind the one before: the same
  // lines in a code block are not the quote.
  let from = 0;
  for (const [raw, text] of drawnFrom) {
    const [written, drawn] = [spaced(raw), spaced(text)];
    let at = source.indexOf(written, from);
    while (at > 0 && source[at - 1] !== '\n') at = source.indexOf(written, at + 1);
    if (at < 0) continue;
    source = source.slice(0, at) + drawn + source.slice(at + written.length);
    // What is kept as it was is passed over; a quote is looked into again, for the quotes inside it.
    from = written === drawn ? at + written.length : at;
  }
  return { html, source, codes, tasks };
}
