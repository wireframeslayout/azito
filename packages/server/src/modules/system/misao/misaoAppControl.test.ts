import { describe, expect, it } from 'vitest';
import { buildStartProbeScript, isBlockedByPolicy } from './misaoAppControl';

describe('a program Windows does not let run', () => {
  it.each(['win32:4551', 'win32:1260\r\n'])('is told by the number of the error (%j)', (output) => {
    expect(isBlockedByPolicy(output)).toBe(true);
  });

  it.each(['started', 'absent', 'win32:5', 'win32:14551', 'An Application Control policy has blocked this file'])('is not read into %j', (output) => {
    expect(isBlockedByPolicy(output)).toBe(false);
  });

  it('is looked for by starting it, with the path quoted', () => {
    expect(buildStartProbeScript("C:\\it's\\misao.exe")).toContain("'C:\\it''s\\misao.exe'");
  });
});
