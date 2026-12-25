import { describe, expect, it } from 'vitest';
import { sessionAllowance } from './sessionAllowance';

const rule = (ruleContent?: string) => ({ type: 'addRules', behavior: 'allow', rules: [{ toolName: 'Bash', ...(ruleContent && { ruleContent }) }] });

describe('what "allow for this conversation" would allow', () => {
  it('names each rule and folder that would be applied', () => {
    expect(sessionAllowance([rule('npm test:*'), { type: 'addDirectories', directories: ['/other'] }, { type: 'setMode', mode: 'acceptEdits' }])).toEqual([
      { type: 'rule', tool: 'Bash', content: 'npm test:*' },
      { type: 'directory', path: '/other' },
    ]);
    expect(sessionAllowance([rule()])).toEqual([{ type: 'rule', tool: 'Bash', content: null }]);
  });

  it('says so when it is all edits', () => {
    expect(sessionAllowance([{ type: 'setMode', mode: 'acceptEdits' }])).toEqual([{ type: 'accept_edits' }]);
  });

  it('is unknown where any part of it cannot be named', () => {
    expect(sessionAllowance([])).toBeNull();
    expect(sessionAllowance([{ type: 'addRules', behavior: 'allow', rules: [{}] }])).toBeNull();
    expect(sessionAllowance([rule('a'), { type: 'addRules', behavior: 'allow' }])).toBeNull();
    expect(sessionAllowance([{ type: 'addDirectories', directories: [1] }])).toBeNull();
  });
});
