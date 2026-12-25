// @vitest-environment jsdom
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import '../i18n';
import DiffFileList from '../components/diff/DiffFileList';

const css = readFileSync(resolve(__dirname, '../styles/global.css'), 'utf-8');

describe('差分の「エディタで開く」ボタン', () => {
  // jsdom evaluates no media queries, so the rule itself is read.
  it('ホバーできない端末では常に見える', () => {
    expect(css).toMatch(/@media \(hover: none\)[^{]*\{\s*\.diff-open-btn \{[^}]*opacity: 1;/);
  });

  it('CSS の切り替えを打ち消すインラインの透明度を持たない', () => {
    render(<DiffFileList files={[{ file: 'a.ts', status: 'M', additions: 1, deletions: 0 }] as never} activeFile={null} onFileClick={() => {}} onOpenFile={() => {}} />);
    const button = screen.getByTitle(/エディタで開く|Open in editor/);
    expect(button).toHaveClass('diff-open-btn');
    expect(button.style.opacity).toBe('');
  });
});
