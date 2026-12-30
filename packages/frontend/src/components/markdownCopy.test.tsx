// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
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
