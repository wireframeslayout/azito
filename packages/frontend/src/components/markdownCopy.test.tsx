// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { codeSources } from './markdownCodeSource';
import MarkdownRenderer from './MarkdownRenderer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container.remove();
});

/** Draws the text as a to-do does, presses every copy button, and tells what was copied and what each block shows. */
async function draw(content: string): Promise<{ copied: string[]; shown: string[] }> {
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  const copied: string[] = [];
  const codeCopy = { label: 'Copy', hiddenNote: 'hidden', onCopy: (source: string) => { copied.push(source); } };
  await act(async () => root!.render(<MarkdownRenderer content={content} quoted remoteImageLabel={(url) => url} codeCopy={codeCopy} />));
  container.querySelectorAll<HTMLButtonElement>('.md-copy-button').forEach((button) => button.click());
  // The line break that closes a block is drawn and not copied.
  return { copied, shown: [...container.querySelectorAll('pre')].map((block) => block.textContent!.replace(/\n$/, '')) };
}

/** A tab first, a tab inside, spaces after. */
const CODE = '\tfirst\tline  \n  second';
const fence = (prefix: string, code = CODE) => ['```sh', ...code.split('\n'), '```'].map((line) => prefix + line).join('\n');

describe('copying a code block', () => {
  it.each([
    ['outside a list', fence('')],
    ['in a bullet', `- step\n\n${fence('  ')}`],
    ['in a numbered item', `1. step\n\n${fence('   ')}`],
    ['in a task', `- [ ] step\n\n${fence('  ')}`],
    ['in a nested item', `- a\n  - b\n\n${fence('    ')}`],
    ['on the line of the marker', `- \`\`\`sh\n${CODE.split('\n').map((line) => `  ${line}`).join('\n')}\n  \`\`\``],
    ['in a quote', fence('> ')],
    ['in a list in a quote', `> - step\n>\n${fence('>   ')}`],
    ['in an item indented with a tab', `- a\n\t- b\n\n${fence('\t  ')}`],
  ])('takes the text as it was written %s', async (_name, content) => {
    const { copied, shown } = await draw(content);
    expect(copied).toEqual([CODE]);
    expect(shown).toEqual([CODE]);
  });

  it('keeps each block to its own text, also where a line before reads the same', async () => {
    const content = `run \`x\`\n\n    x\n\n- a\n\n  \`\`\`\n  \tx\n  \`\`\`\n- b\n\n  \`\`\`\n      x\n  \`\`\`\n\n\`\`\`\n\tx\n\`\`\``;
    expect((await draw(content)).copied).toEqual(['x', '\tx', '    x', '\tx']);
  });

  it('keeps what the eye cannot tell, blank lines of spaces and tabs, and the line ends as written', async () => {
    const code = ['a\u200b\tb', ' \t', '', 'c'];
    const content = ['- a', '', '  ```', ...code.map((line) => (line ? `  ${line}` : '')), '  ```'].join('\r\n');
    expect((await draw(content)).copied).toEqual([code.join('\r\n')]);
  });

  it('copies an indented block of a list as written', async () => {
    expect((await draw('- a\n\n      x\ty\n      \tz')).copied).toEqual(['x\ty\n\tz']);
  });

  it('takes off the indentation of the list and of the fence, and no more, where a tab makes it', async () => {
    expect((await draw('- a\n\n\t```\n\t\tx\n\t```')).copied).toEqual(['\tx']);
  });
});

const block = (...lines: string[]) => lines.join('\n');

describe('the block a button copies is the block it stands on', () => {
  it.each([
    ['a line behind the closing mark of the block before', block('```text', 'one', '```', 'echo\tx', '', '```text', 'echo    x', '```'), ['one', 'echo    x']],
    ['the same line inside <pre>', block('<pre>', '```', 'echo\tx', '```', '</pre>', '', '```', 'echo    x', '```'), []],
    ['the same line inside a comment', block('<!--', '```', 'echo\tx', '```', '-->', '', '```', 'echo    x', '```'), []],
    ['the same line inside an HTML block', block('<div>', '```', 'echo\tx', '```', '', '```', 'echo    x', '```'), []],
    ['two blocks that read the same', block('```', 'a\tb', '```', '', '```', 'a    b', '```'), ['a\tb', 'a    b']],
    ['a fence inside a fence', block('````', '```', '\tx', '```', '````', '', '```', '\tx', '```'), ['```\n\tx\n```', '\tx']],
    ['a tilde fence holding backticks', block('~~~', '```', '\tx', '~~~'), ['```\n\tx']],
    ['a fence nobody closes', block('text', '', '```', '\ta', 'b'), ['\ta\nb']],
    ['a fence nobody closes in a list, and a block behind the list', block('- ```', '  \ta', '', '```', '\tb', '```'), ['\ta', '\tb']],
  ])('%s', async (_name, content, expected) => {
    expect((await draw(content)).copied).toEqual(expected);
  });

  const inner = '\tx\ty';
  const at = (first: string, rest = first) => [`${first}\`\`\``, `${rest}${inner}`, `${rest}\`\`\``].join('\n');
  it.each([
    ['at the margin', at('')],
    ['one space in', at(' ')],
    ['three spaces in', at('   ')],
    ['on a bullet', at('- ', '  ')],
    ['on a star', at('* ', '  ')],
    ['on a number', at('10. ', '    ')],
    ['under a paragraph of an item', block('- a', '', at('  '))],
    ['right under an item', block('- a', at('  '))],
    ['in a second item', block('- a', '- b', '', at('  '))],
    ['three lists deep', block('- a', '  - b', '    - c', '', at('      '))],
    ['in a list in a number', block('1. a', '   - b', '', at('     '))],
    ['in a quote', at('> ')],
    ['in two quotes', at('> > ')],
    ['in a list in a quote', block('> - a', '>', at('>   '))],
    ['in a quote in a list', block('- a', '', at('  > '))],
    ['behind a heading', block('# a', at(''))],
    ['behind a table', block('| a |', '|---|', '| b |', '', at(''))],
  ])('takes the block %s', async (_name, content) => {
    expect((await draw(content)).copied).toEqual([inner]);
  });
});

describe('a source that cannot be read the same way', () => {
  const token = (text: string) => ({ text, raw: '```' });

  it('gives no block of the text a button', () => {
    const content = block('```', 'a', '```', '', '```', 'b', '```');
    expect(codeSources(content, [token('a'), token('b')])?.map((source) => source.written)).toEqual(['a', 'b']);
    expect(codeSources(content, [token('a'), token('other')])).toBeNull();
    expect(codeSources(content, [token('a')])).toBeNull();
    expect(codeSources(content, [token('a'), token('b'), token('c')])).toBeNull();
  });
});

it.each([
  ['closed by another tag', '<pre>\n</style>\n```\necho\tx\n```\n</pre>\n\n<div\tx>\n```\necho    x\n```'],
  ['of a comment', '<!--\n```\n    x\n```\n-->\n\n- a\n\n  ```\n  \tx\n  ```'],
])('offers nothing to copy where HTML holds the marks of a code block (%s)', async (_name, content) => {
  expect((await draw(content)).copied).toEqual([]);
});

it('says nothing is left out of a quote in a list that holds a tab', async () => {
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  const told: boolean[] = [];
  await act(async () => root!.render(<MarkdownRenderer content={'- a\n\n  > b\tc\n  > d'} quoted onUnshown={(unshown) => told.push(unshown)} />));
  expect(told).toEqual([false]);
});
