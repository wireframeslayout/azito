// A step's conversation is given no key to the hub: what the builtin workflows ask of it has to work without one.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const harness = path.resolve(__dirname, '../../../../../harness');
const filesUnder = (dir: string): string[] => fs.readdirSync(dir, { recursive: true, encoding: 'utf8' })
  .map((name) => path.join(dir, name))
  .filter((file) => fs.statSync(file).isFile());

/** What calls the hub's API, or reads a key to it. */
const NEEDS_A_KEY = /AZITO_UI_TOKEN|AZITO_URL|\/api\/|ui-token|operator\.env|mcp__azito__/;

describe('the skills of the builtin workflows', () => {
  const skills = [...new Set(filesUnder(path.join(harness, 'workflows'))
    .flatMap((file) => [...fs.readFileSync(file, 'utf8').matchAll(/^skill = "([^"]+)"/gm)].map((match) => match[1])))];

  it('are the five phase packages and the review of a batch', () => {
    expect(skills.sort()).toEqual([
      'batch-review-default', 'implementing-default', 'planning-default', 'pushing-default', 'reviewing-default', 'testing-default',
    ]);
  });

  it('use no key to the hub', () => {
    const files = [...skills.flatMap((skill) => filesUnder(path.join(harness, 'sidekicks', skill))), ...filesUnder(path.join(harness, 'prompt-modules'))];
    expect(files.filter((file) => NEEDS_A_KEY.test(fs.readFileSync(file, 'utf8')))).toEqual([]);
  });
});
