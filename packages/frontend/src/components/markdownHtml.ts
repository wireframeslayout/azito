import { marked } from 'marked';
import { isNumericCell } from './markdownCells';

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const cellsOf = (row: string) => row.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).length;

/**
 * Whether Markdown leaves some of the text out of what it draws: a link definition, what follows the language of a code block,
 * the title of a link or an image, or a cell beyond the columns of its table.
 */
export function hasUnshownText(content: string): boolean {
  let found = false;
  marked.walkTokens(marked.lexer(content), (token) => {
    if (token.type === 'def') found = true;
    else if ((token.type === 'link' || token.type === 'image') && token.title) found = true;
    else if (token.type === 'code' && /\s/.test((token.lang ?? '').trim())) found = true;
    else if (token.type === 'table') found ||= token.raw.trim().split('\n').slice(2).some((row) => cellsOf(row) > token.header.length);
  });
  return found;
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

/** `literal`: HTML written in the text is not read as HTML; it is shown as the characters it is. */
export function buildMarkdownHtml(content: string, literal = false, marks?: Marks): BuiltMarkdown {
  const renderer = new marked.Renderer();
  const originalCode = renderer.code;
  const originalTable = renderer.table;
  const originalCell = renderer.tablecell;
  const mermaidBlocks: string[] = [];
  const codes: string[] = [];
  const tasks: boolean[] = [];
  renderer.code = function (token) {
    const html = token.lang === 'mermaid'
      ? `<div class="mermaid-placeholder" data-idx="${mermaidBlocks.push(token.text) - 1}"></div>`
      : originalCode.call(this, token);
    return marks?.copy ? `<div class="md-copy md-copy-${marks.nonce}-${codes.push(token.text) - 1}">${html}</div>` : html;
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
    renderer.html = ({ text, block }) => (block ? `<pre class="md-raw">${escapeHtml(text)}</pre>` : escapeHtml(text));
    // A box would not be allowed through: whether it is ticked is said in text.
    renderer.checkbox = ({ checked }) => (checked ? '☑ ' : '☐ ');
  }
  if (marks?.tasks) renderer.checkbox = ({ checked }) => `<em class="md-task-${marks.nonce}-${tasks.push(checked) - 1}"></em> `;
  return { html: marked.parse(content, { renderer, async: false }), mermaidBlocks, codes, tasks };
}
