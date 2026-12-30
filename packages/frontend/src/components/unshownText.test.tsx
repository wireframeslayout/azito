// @vitest-environment jsdom
// What a text somebody is about to act on leaves out of its drawing, judged by comparing the drawing with the text.
import '@testing-library/jest-dom/vitest';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import MarkdownRenderer from './MarkdownRenderer';
import { leavesTextOut } from './unshownText';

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
    const { text } = draw(source);
    const started = performance.now();
    expect(leavesTextOut(source, text)).toBe(false);
    expect(performance.now() - started).toBeLessThan(200);
  });
});
