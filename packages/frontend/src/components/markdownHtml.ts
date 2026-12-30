import { marked } from 'marked';
import { isNumericCell } from './markdownCells';
import { codeSources } from './markdownCodeSource';

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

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

/** Where the screen adds controls of its own. `nonce` is in the class of each place, so that no text can name one. */
export interface Marks {
  nonce: string;
  copy: boolean;
  tasks: boolean;
}

export interface BuiltMarkdown {
  html: string;
  mermaidBlocks: string[];
  /** The text of each marked code block as it was written, and whether each marked task was ticked. */
  codes: string[];
  tasks: boolean[];
}

/** The address as it was written, kept through the sanitizer (which drops one it does not know) to be shown. */
const writtenAddress = (href: string) => ` data-to="${encodeURIComponent(href.replace(/\p{Cs}/gu, '�'))}"`;

/** `literal`: HTML written in the text is not read as HTML; it is shown as the characters it is. */
export function buildMarkdownHtml(content: string, literal = false, marks?: Marks): BuiltMarkdown {
  const renderer = new marked.Renderer();
  const originalCode = renderer.code;
  const originalTable = renderer.table;
  const originalCell = renderer.tablecell;
  const mermaidBlocks: string[] = [];
  const codes: string[] = [];
  const tasks: boolean[] = [];
  const sourceOf = marks?.copy ? codeSources(content) : null;
  renderer.code = function (token) {
    const source = sourceOf?.(token);
    const drawn = source ? { ...token, text: source.shown } : token;
    const html = drawn.lang === 'mermaid'
      ? `<div class="mermaid-placeholder" data-idx="${mermaidBlocks.push(drawn.text) - 1}"></div>`
      : originalCode.call(this, drawn);
    return source ? `<div class="md-copy md-copy-${marks!.nonce}-${codes.push(source.written) - 1}">${html}</div>` : html;
  };
  renderer.table = function (token) {
    const numericColumns = token.header.map((_, index) =>
      !token.align[index] && token.rows.length > 0 && token.rows.every((row) => isNumericCell(row[index].text)),
    );
    let column = 0;
    const table = originalTable.call(this, token).replace(/<th(?=[ >])/g, (tag) =>
      numericColumns[column++] ? `${tag} class="md-numeric"` : tag,
    );
    return `<div class="md-table-wrap">${table}</div>`;
  };
  renderer.tablecell = function (token) {
    const html = originalCell.call(this, token);
    return !token.header && isNumericCell(token.text) ? html.replace('<td', '<td class="md-numeric"') : html;
  };
  if (literal) {
    const drawCode = renderer.code;
    const drawTable = renderer.table;
    const drawLink = renderer.link;
    const drawImage = renderer.image;
    // What follows the fence is not drawn by Markdown: it is said above the block.
    renderer.code = function (token) {
      const about = token.lang?.trim();
      return `${about ? `<div class="md-code-lang">${escapeHtml(about)}</div>` : ''}${drawCode.call(this, token)}`;
    };
    // Cells beyond the columns are dropped by Markdown: they are put under the table.
    renderer.table = function (token) {
      const beyond = token.raw.trim().split('\n').slice(2).flatMap((row) => cellsOf(row).slice(token.header.length));
      const extra = beyond.length > 0 ? `<pre class="md-raw">${escapeHtml(beyond.join(' | '))}</pre>` : '';
      return `${drawTable.call(this, token)}${extra}`;
    };
    renderer.link = function (token) {
      return drawLink.call(this, token).replace(/^<a /, `<a${writtenAddress(token.href)} `);
    };
    renderer.image = function (token) {
      return drawImage.call(this, token).replace(/^<img /, `<img${writtenAddress(token.href)} `);
    };
    renderer.html = ({ text, block }) => (block ? `<pre class="md-raw">${escapeHtml(text)}</pre>` : escapeHtml(text));
    // A box would not be allowed through: whether it is ticked is said in text.
    renderer.checkbox = ({ checked }) => (checked ? '☑ ' : '☐ ');
  }
  if (marks?.tasks) renderer.checkbox = ({ checked }) => `<em class="md-task-${marks.nonce}-${tasks.push(checked) - 1}"></em> `;
  return { html: marked.parse(content, { renderer, async: false }), mermaidBlocks, codes, tasks };
}
