import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import en from './locales/en/browser.json';
import ja from './locales/ja/browser.json';

describe('how to install Chromium on Windows', () => {
  it.each([['en', en], ['ja', ja]])('names the version the server tells, in %s', (_lang, messages) => {
    expect(messages.connection.runtimeMissingWindows).toContain('npx playwright@{{version}} install chromium');
  });

  // `--mono` is defined nowhere.
  it.each(['../components/actions/actions.css', '../styles/global.css'])('%s draws the command in the monospace of the theme', (file) => {
    const css = fs.readFileSync(path.join(__dirname, file), 'utf8');
    for (const rule of css.split('\n').filter((line) => /^\.(action-row-subject|browser-failure-details pre)\b/.test(line))) {
      expect(rule).toContain('var(--font-mono)');
    }
    expect(css).toMatch(/^\.(action-row-subject|browser-failure-details pre)\b/m);
  });
});
