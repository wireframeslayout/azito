import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import en from './locales/en/browser.json';
import ja from './locales/ja/browser.json';

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? sourceFiles(file) : /\.(?:css|ts|tsx)$/.test(entry.name) ? [file] : [];
  });
}

it('does not use the undefined monospace token anywhere in frontend source', () => {
  const sourceRoot = path.resolve(__dirname, '..');
  const undefinedMono = 'var(--' + 'mono)';
  const offenders = sourceFiles(sourceRoot).filter((file) => fs.readFileSync(file, 'utf8').includes(undefinedMono));
  expect(offenders).toEqual([]);
});

describe('how to install Chromium on Windows', () => {
  it.each([['en', en], ['ja', ja]])('names the version the server tells, in %s', (_lang, messages) => {
    expect(messages.connection.runtimeMissingWindows).toContain('npx playwright@{{version}} install chromium');
  });

  it.each(['../components/actions/actions.css', '../styles/global.css'])('%s draws the command in the monospace of the theme', (file) => {
    const css = fs.readFileSync(path.join(__dirname, file), 'utf8');
    for (const rule of css.split('\n').filter((line) => /^\.(action-row-subject|browser-failure-details pre)\b/.test(line))) {
      expect(rule).toContain('var(--font-mono)');
    }
    expect(css).toMatch(/^\.(action-row-subject|browser-failure-details pre)\b/m);
  });
});
