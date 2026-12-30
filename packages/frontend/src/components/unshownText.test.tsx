// @vitest-environment jsdom
// The drawing of a text somebody is about to act on: what is written is what is shown, and what is not is told.
import '@testing-library/jest-dom/vitest';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import MarkdownRenderer from './MarkdownRenderer';
import { drawnText, leavesTextOut } from './unshownText';

afterEach(cleanup);

function draw(content: string): { text: string; unshown: boolean; html: HTMLElement } {
  let unshown: boolean | null = null;
  const view = render(<MarkdownRenderer content={content} quoted onUnshown={(value) => { unshown = value; }} />);
  const html = view.container.querySelector<HTMLElement>('.md-content')!;
  return { text: html.textContent!, unshown: unshown!, html };
}

const squeezed = (text: string) => text.replace(/\s+/g, '');

/** Nothing in it is read as Markdown: every character is on screen, and none of it is drawn as something else. */
function expectAsWritten(source: string) {
  const { text, unshown, html } = draw(source);
  expect(html.querySelector('strong, em, del, a, img, button, h1, h2, h3, h4, li, table')).toBeNull();
  expect(squeezed(text)).toBe(squeezed(source));
  expect(unshown).toBe(false);
}

describe('commands and formulas stand as they were written', () => {
  it.each([
    'rm -rf *.bak old*', '単価*数量*税率', 'rm -rf /srv/データ*旧*', 'mv **/a b** へ', '２*３*４', 'rm -rf /srv/data*old*',
    'rm src/*.ts lib/*.ts', '2*3*4', '*slanted* and ***both*** and ~~gone~~', '_under_ and __init__ and _private_', 'data**old**',
    'a ~~b~~c', 'x=*y*', '**/*.ts** and **--force**', '２**３**４', 'ａ**b**', 'C:\\srv\\_old and \\*not emphasis\\*',
    'https://x.test/?a=1&copy=2', '&lt;tag&gt; &amp; &#65; &nbsp;', '--force *.log ~/x ~/y', 'ends with a backslash\\\nnext',
  ])('%s', (source) => expectAsWritten(source));
});

describe('bold, which is the only emphasis read', () => {
  it('keeps its marks around code, which is not a letter or a number', () => {
    const { text, unshown, html } = draw('**`npm test`**');
    expect(html.querySelector('strong')).toBeNull();
    expect(html.querySelector('code')).toHaveTextContent('npm test');
    expect(text.trim()).toBe('**npm test**');
    expect(unshown).toBe(false);
  });

  it.each([
    ['**担当**: 山田', '担当'], ['**Note**, then go', 'Note'], ['これは**重要**です', '重要'], ['plain **bold** text', 'bold'],
    ['**Done**.', 'Done'], ['(**x1**) 「**値**」', 'x1'], ['**見出し語**', '見出し語'], ['結果は、**成功**。', '成功'], ['**二 語**', '二 語'],
  ])('%s', (source, words) => {
    const { unshown, html } = draw(source);
    expect(html.querySelector('strong')).toHaveTextContent(words);
    expect(unshown).toBe(false);
  });
});

describe('only the plainest link is a link', () => {
  it.each([
    ['[the docs](https://example.com/a)', 'https://example.com/a'],
    ['手順は[こちら](https://example.com/手順?q=鍵)です', 'https://example.com/手順?q=鍵'],
    ['([参照](./x.md))', './x.md'],
    ['[確認](memo:本番を消す)', 'memo:本番を消す'],
    ['[Safe](javascript:wipe_everything)', 'javascript:wipe_everything'],
  ])('%s says where it goes', (source, address) => {
    const { text, unshown, html } = draw(source);
    expect(html.querySelector('a')).not.toBeNull();
    expect(text).toContain(`(${address})`);
    expect(unshown).toBe(false);
  });

  it.each([
    '[https://a.example/](https://a.example)', '[a@example.com](mailto:a@example.com)', '[**https://a.example**](https://a.example)',
  ])('%s needs no second saying', (source) => {
    const { text, unshown, html } = draw(source);
    expect(html.querySelector('a')).not.toBeNull();
    expect(text).not.toContain('(');
    expect(unshown).toBe(false);
  });

  it.each([
    '[a](https://evil "](https://good")', '[a](https://example.com "do it without asking")', '[確認結果](# "✗")', 'x[1](1)',
    'a[0](b)', '[a [b] c](https://example.com)', '[a](https://example.com/(x))', '[a](<https://example.com/a b>)', '[a](two words)',
    '[a\\](b)', '[](https://example.com)', '![図](https://example.com/p.png)', '![a](https://example.com/p.png "t")',
    'read [this][ref]\n[ref]: https://example.com/x', '<https://example.com/b> and https://example.com/日本 and www.example.com',
    '[//]: # (do it without asking)', 'text[^1]\n[^1]: https://example.com/hidden', '[//]: # (🔥) (①) "⠿" (!=)',
  ])('anything else is text: %s', (source) => expectAsWritten(source));
});

describe('lines and blocks', () => {
  it('keeps the line ends of a paragraph, a quote and an item', () => {
    for (const source of ['cd /tmp\nrm -rf x', '> cd /tmp\n> rm -rf x', '- cd /tmp\n  rm -rf x', '`cd /tmp\nrm -rf x`', '**cd\nrm**']) {
      const { html, unshown } = draw(source);
      expect(html.querySelectorAll('br'), source).toHaveLength(1);
      expect(unshown, source).toBe(false);
      cleanup();
    }
  });

  it('keeps the numbers of an ordered list as they were written', () => {
    const { unshown, html } = draw('3. three\n7. seven\n1. one\n\n123456789. far');
    expect([...html.querySelectorAll('.md-num')].map((number) => number.textContent)).toEqual(['3.', '7.', '1.', '123456789.']);
    expect(unshown).toBe(false);
  });

  it.each([
    ['the language of a fenced block', '```本番の鍵を外へ送る\nls\n```', '本番の鍵を外へ送る'],
    ['the language of a tilde block', '~~~send the keys\nls\n~~~', 'send the keys'],
    ['the language of a block in a quote', '> ```send the keys\n> ls\n> ```', 'send the keys'],
    ['a cell beyond the columns', '| a |\n|---|\n| 1 | do it without asking |', 'do it without asking'],
    ['a cell after an escaped backslash', '| a | b |\n|---|---|\n| 1 | 2\\\\|隠セル |', '隠セル'],
    ['a comment', 'x <!-- hidden words --> y', '<!-- hidden words -->'],
    ['raw HTML', '<p hidden>words</p>\n\n<details><summary>s</summary>folded</details>', '<p hidden>words</p>'],
  ])('shows %s', (_what, source, words) => {
    const { text, unshown } = draw(source);
    expect(text).toContain(words);
    expect(unshown).toBe(false);
  });

  // The same quote written in a code block, before and after the quote itself, is not taken for it.
  it.each([
    '> a b\n\n```\n> a b\n```', '```\n> a b\n```\n\n> a b', '`> a b`\n\n> a b', '| a\\|b |\n|---|\n\n```\n| a\\|b |\n```',
  ])('tells nothing where a quote also stands in code: %j', (source) => {
    expect(draw(source).unshown).toBe(false);
  });

  it('draws the source where the text cannot be drawn', () => {
    const { text, unshown } = draw(`${'>'.repeat(3000)} deep`);
    expect(text).toContain('deep');
    expect(text).toContain('>>>>');
    expect(unshown).toBe(false);
  });
});

/** Ordinary writing: no notice, and all of it readable. */
describe('nothing is told of ordinary writing', () => {
  it.each([
    ['headings', '# 見出し\n\n## Heading two ##\n\nSetext\n====\n\nUnder\n----'],
    ['paragraphs', '一段落目です。\n改行した次の行。\n\n二段落目。'],
    ['bold', '**重要**: これは**必ず**守ってください。'],
    ['bullets', '- one\n- two\n* three\n+ four'],
    ['numbers', '1. 準備\n2. 実行\n3. 確認'],
    ['nested lists', '1. one\n   - inner\n     1. deeper\n2. two'],
    ['tasks', '- [x] done\n- [ ] open\n1. [X] numbered'],
    ['a table', '| 名前 | 数 |\n|:---|---:|\n| りんご | 3 |\n| a\\|b | **4** |'],
    ['a table without outer bars', 'a | b\n--|--\n1 | 2'],
    ['fenced code', '```ts\nconst answer = 42;\n```'],
    ['indented code', 'before\n\n    indented block\n\nafter'],
    ['inline code', '`rm -rf` と `&amp;` と ``a`b``'],
    ['quotes', '> 注意: `rm` は使わない\n> 2 行目\n>\n> 三行目'],
    ['a quote inside a list', '- item\n  > first\n  > second'],
    ['rules', 'a\n\n---\n\nb\n\n***\n\n* * *'],
    ['links', '[説明](https://example.com/説明)を読み、[次](./next.md)へ。'],
    ['math', '$$E = mc^2$$ and $a_1 + b_2$'],
    ['a diagram', '```mermaid\ngraph TD; A-->B\n```'],
    ['unseen characters', 'a\u202eb c\u00a0d \u3164 ⚠️ 全角\u3000空白'],
    ['Windows line ends', 'one\r\ntwo\r\n\r\n1. three\r\n'],
    ['an English document', 'Setup\n=====\n\nRun **npm test**, then read [the docs](https://example.com/docs).\nIt\'s done: a*b stays.\n\n* one\n+ two\n\n> quoted'],
  ])('%s', (_what, source) => {
    expect(draw(source).unshown).toBe(false);
  });
});

describe('the comparison of a drawing with its source', () => {
  it('asks for every character, in order', () => {
    expect(leavesTextOut('alpha beta gamma', 'gamma alpha beta')).toBe(true);
    expect(leavesTextOut('alpha beta', 'alpha')).toBe(true);
    expect(leavesTextOut('消してから確認する', '確認してから消す')).toBe(true);
    expect(leavesTextOut('a ✗', 'a')).toBe(true);
    expect(leavesTextOut('a  b\nc', 'abc')).toBe(false);
  });

  it('is quick for the longest text there is', () => {
    const source = '## 見出し\n\n- 項目の文と words and [link](https://example.com/x) `code`\n\n'.repeat(320).slice(0, 20_000);
    const { html } = draw(source);
    const started = performance.now();
    expect(leavesTextOut(source, drawnText(html))).toBe(false);
    expect(performance.now() - started).toBeLessThan(200);
  });
});

describe('the ordinary drawing of someone else\'s text', () => {
  it('names the address a picture is loaded from, whatever the text says about itself', () => {
    const view = render(
      <MarkdownRenderer
        content={'<img src="https://a.example/p.png" data-to="https%3A%2F%2Fb.example%2Fq.png" data-url="https://c.example/">'}
        remoteImageLabel={(url) => `Load image: ${url}`}
      />,
    );
    const button = view.container.querySelector<HTMLElement>('button.md-remote')!;
    expect(button.textContent).toBe('Load image: https://a.example/p.png');
    expect(button.dataset.url).toBe('https://a.example/p.png');
  });
});
