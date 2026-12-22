import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { showsAskUserQuestionPicker } from './questionScreen';

const FIXTURE_DIR = path.resolve(__dirname, '../../../../shared/src/__fixtures__/claude-2.1.263');
const fixture = (name: string): string => fs.readFileSync(path.join(FIXTURE_DIR, name), 'utf8');

describe('showsAskUserQuestionPicker', () => {
  it.each(['blocked-ask-80x24.txt', 'blocked-ask-120x50.txt'])('is true for the real AskUserQuestion screen %s', (name) => {
    expect(showsAskUserQuestionPicker(fixture(name))).toBe(true);
  });

  it.each(['blocked-perm-80x24.txt', 'blocked-perm-120x50.txt', 'idle-80x24.txt', 'idle-120x50.txt', 'working-80x24.txt', 'working-120x50.txt'])('is false for %s', (name) => {
    expect(showsAskUserQuestionPicker(fixture(name))).toBe(false);
  });

  it('is false for a shell prompt', () => {
    expect(showsAskUserQuestionPicker('user@host:~/work$ ')).toBe(false);
  });

  it('is false when the picker is only in the scrollback above something else', () => {
    const picker = fixture('blocked-ask-80x24.txt');
    expect(showsAskUserQuestionPicker(`${picker}\nuser@host:~/work$ ls\nfile-a  file-b\nuser@host:~/work$ `)).toBe(false);
  });

  it('is false for a bare key hint with no picker around it', () => {
    expect(showsAskUserQuestionPicker('Enter to select · Esc to cancel')).toBe(false);
  });
});
