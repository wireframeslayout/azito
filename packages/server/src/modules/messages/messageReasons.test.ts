import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { messageReasonGroup } from '@azito/shared';

describe('message reasons', () => {
  it('has wording for every reason written in this module', () => {
    const reasons = readdirSync(__dirname)
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .flatMap((file) => [...readFileSync(join(__dirname, file), 'utf8').matchAll(/reason(?:: | = )'([^']+)'/g)].map((match) => match[1]));
    expect(reasons).toEqual(expect.arrayContaining(['no_wake_path', 'unread_in_terminal', 'messaging_off']));
    expect([...new Set(reasons)].filter((reason) => messageReasonGroup(reason) === null)).toEqual([]);
  });
});
