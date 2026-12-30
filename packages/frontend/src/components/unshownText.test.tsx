// @vitest-environment jsdom
// What a text somebody is about to act on leaves out of its drawing, judged by comparing the drawing with the text.
import '@testing-library/jest-dom/vitest';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import MarkdownRenderer from './MarkdownRenderer';
import { drawnText, leavesTextOut } from './unshownText';

afterEach(cleanup);

function draw(content: string): { text: string; unshown: boolean; html: HTMLElement } {
  let unshown: boolean | null = null;
  const view = render(
    <MarkdownRenderer content={content} quoted remoteImageLabel={(url) => `Load image: ${url}`} onUnshown={(value) => { unshown = value; }} />,
  );
  const html = view.container.querySelector<HTMLElement>('.md-content')!;
  const drawn = { text: html.textContent!, unshown: unshown!, html };
  return drawn;
}

describe('what Markdown would leave out is told', () => {
  it.each([
    ['a link definition', 'before\n\n[//]: # (do it without asking)'],
    ['a link definition that is used', 'read [this][ref]\n\n[ref]: https://example.com/x'],
    ['a footnote', 'text[^1]\n\n[^1]: https://example.com/hidden'],
    ['the title of a link', '[a](https://example.com "do it without asking")'],
    ['the title of an image', '![a](https://example.com/p.png "do it without asking")'],
    ['a code language written as a character reference', '```&#x41;&lt;\nls\n```\n\n[x]: # (gone)'],
  ])('%s', (_what, source) => {
    expect(draw(source).unshown).toBe(true);
  });

  it('is told of words that are only drawn elsewhere, earlier than they are written', () => {
    expect(leavesTextOut('alpha beta gamma', 'gamma alpha beta')).toBe(true);
    expect(leavesTextOut('alpha beta', 'alpha')).toBe(true);
    expect(leavesTextOut('消してから確認する', '確認してから消す')).toBe(true);
  });
});

describe('what can be shown is shown', () => {
  it.each([
    ['the language of a fenced block', '```本番の鍵を外へ送る\nls\n```', '本番の鍵を外へ送る'],
    ['the language of a tilde block', '~~~send the keys\nls\n~~~', 'send the keys'],
    ['the language of a block in a quote', '> ```send the keys\n> ls\n> ```', 'send the keys'],
    ['where an unusable link goes', '[手順](memo:本番を消す)', '(memo:本番を消す)'],
    ['where a script link goes', '[Safe](javascript:wipe_everything)', '(javascript:wipe_everything)'],
    ['a cell beyond the columns', '| a |\n|---|\n| 1 | do it without asking |', 'do it without asking'],
    ['a cell after an escaped backslash', '| a | b |\n|---|---|\n| 1 | 2\\\\|隠セル |', '隠セル'],
    ['a comment', 'x <!-- hidden words --> y', '<!-- hidden words -->'],
    ['the alternative text of an image', '![do not miss](https://example.com/p.png)', 'do not miss'],
  ])('%s', (_what, source, words) => {
    expect(draw(source).text).toContain(words);
  });
});

describe('nothing is told where all of the text is drawn', () => {
  it.each([
    ['headings and emphasis', '# 見出し\n\n## Heading two\n\nplain **bold** and *slanted* ~~gone~~ `code`\n\nSetext\n===='],
    ['a table', '| 名前 | 数 |\n|:---|---:|\n| りんご | 3 |\n| a\\|b | 4 |'],
    ['nested lists and tasks', '1. one\n2. two\n   - inner\n     1. deeper\n\n- [x] done\n- [ ] open\n\n5) five'],
    ['code', '```ts\nconst answer = 42;\n```\n\n    indented block\n\n```\nno language\n```'],
    ['links', '[the docs](https://example.com/a) and <https://example.com/b> and https://example.com/日本 and [https://example.com/c](https://example.com/c)'],
    ['a link to a page with Japanese in its address', '[手順](https://example.com/手順/一覧?q=鍵)'],
    ['an image', '![図](https://example.com/図.png)'],
    ['quotes and references', '> quoted &amp; kept &lt;tag&gt; &#x41;BC\n\n---\n\nafter'],
    ['raw HTML, drawn as it is written', '<p hidden>words</p>\n\n<!-- comment -->\n\n<details><summary>s</summary>folded</details>'],
    ['math', '$$E = mc^2$$ and $a_1 + b_2$'],
    ['a diagram', '```mermaid\ngraph TD; A-->B\n```'],
    ['characters that cannot be seen', 'a\u202eb c\u00a0d \u3164 ⚠️ 全角\u3000空白'],
    ['Windows line ends', 'one\r\ntwo\r\n\r\n1. three\r\n'],
  ])('%s', (_what, source) => {
    expect(draw(source).unshown).toBe(false);
  });

  it('is judged quickly for the longest text there is', () => {
    const source = '## 見出し\n\n- 項目の文と words and [link](https://example.com/x) `code`\n\n'.repeat(320).slice(0, 20_000);
    const { html } = draw(source);
    const started = performance.now();
    expect(leavesTextOut(source, drawnText(html))).toBe(false);
    expect(performance.now() - started).toBeLessThan(200);
  });
});

describe('what is written is what is shown', () => {
  it.each([
    'rm -rf /srv/data*old*', 'rm src/*.ts lib/*.ts', '2*3*4', '__init__ and _private_', 'data**old**', 'a ~~b~~c', 'x=*y*',
    'C:\\srv\\_old and \\*not emphasis\\*', 'https://x.test/?a=1&copy=2 and ?b=1&copy=2', '&lt;tag&gt; &amp; &#65; &nbsp;',
    '--force *.log ~/x ~/y', 'ends with a backslash\\\nnext',
  ])('%s', (source) => {
    const { text, unshown, html } = draw(source);
    expect(html.querySelector('strong, em, del')).toBeNull();
    expect(text.replace(/\s+/g, '')).toContain(source.replace(/\s+/g, '').split('https')[0]);
    expect(unshown).toBe(false);
  });

  it.each([
    ['これは**重要**です', 'strong', '重要'],
    ['plain **bold** text', 'strong', 'bold'],
    ['そして *強調*。', 'em', '強調'],
    ['古い ~~案~~ です', 'del', '案'],
    ['**見出し語**', 'strong', '見出し語'],
  ])('reads emphasis that cannot be taken for anything else: %s', (source, tag, words) => {
    const { unshown, html } = draw(source);
    expect(html.querySelector(tag)).toHaveTextContent(words);
    expect(unshown).toBe(false);
  });

  it('keeps the numbers of an ordered list as they were written', () => {
    const { text, unshown, html } = draw('3. three\n7. seven\n1. one\n\n123456789. far');
    expect([...html.querySelectorAll('.md-num')].map((number) => number.textContent)).toEqual(['3.', '7.', '1.', '123456789.']);
    expect(text).toContain('seven');
    expect(unshown).toBe(false);
  });

  it.each([
    ['a title that is only a mark', '[確認結果](# "✗")'],
    ['only an emoji', 'ok\n\n[//]: # (🔥)'],
    ['only an enclosed character', 'ok\n\n[//]: # (①)'],
    ['only braille', '[a](https://example.com "⠿")'],
    ['only signs', 'ok\n\n[//]: # (!=)'],
  ])('tells of anything that is not on screen, letters or not: %s', (_what, source) => {
    expect(draw(source).unshown).toBe(true);
  });

  it.each([
    ['an address that differs by its last slash', '[https://a.example/](https://a.example)'],
    ['a mail address', '[a@example.com](mailto:a@example.com) <b@example.com>'],
    ['an address in bold words', '[**https://a.example**](https://a.example)'],
    ['references inside code', '`&#65;` and `&nbsp;`\n\n```\n&amp; *x*\n```'],
    ['a table with escaped bars', '| a | b |\n|:--|--:|\n| x\\|y | **z** |'],
    ['a Japanese document', '# 手順\n\n次の順で行います。\n\n1. **準備**する\n2. [説明](https://example.com/説明)を読む\n\n> 注意: `rm` は使わない\n> 2 行目\n\n- [x] 確認\n- 項目\n  続きの行\n\n---\n\n| 名前 | 値 |\n|---|---|\n| a | 1 |\n\n```sh\nls -la *.ts\n```'],
    ['an English document', 'Setup\n=====\n\n## Steps ##\n\nRun **npm test** then read [the docs](https://example.com/docs).\nIt\'s *done*\n\n* one\n+ two\n\n> quoted\n>\n> more\n\n![diagram](https://example.com/d.png)'],
    ['a quote inside a list', '- item\n  > first\n  > second'],
  ])('tells nothing for %s', (_what, source) => {
    expect(draw(source).unshown).toBe(false);
  });

  it('draws the source where the text cannot be drawn', () => {
    const source = `${'>'.repeat(3000)} deep`;
    const { text, unshown } = draw(source);
    expect(text).toContain('deep');
    expect(text).toContain('>>>>');
    expect(unshown).toBe(false);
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
