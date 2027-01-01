// The `curl` calls and the example bodies of the `/azt-mission` skill, held to the routes and the contract of today.
import fs from 'node:fs';
import path from 'node:path';
import { contract, routeAccess, type RouteDefinition } from '@azito/contract';
import { describe, expect, it } from 'vitest';
import { resolveRoot } from '../shared/releaseInfo';

const skill = path.join(resolveRoot(), 'harness', 'skills', 'azt-mission');
const read = (file: string): string => fs.readFileSync(path.join(skill, file), 'utf-8').replace(/\r\n/g, '\n');
const HUB = '"${AZITO_URL:-http://localhost:3001}';

interface Call {
  method: string;
  path: string;
}

/** The `curl` commands of the code blocks, their continued lines joined. */
function calls(text: string): Call[] {
  const blocks = [...text.matchAll(/```bash\n([\s\S]*?)```/g)].map((match) => match[1].replace(/\\\n\s*/g, ' '));
  return blocks.flatMap((block) => block.split('\n')).flatMap((line) => line.split(/(?=\bcurl )/).filter((part) => part.startsWith('curl '))).map((command) => {
    const url = command.split(HUB)[1]?.split('"')[0];
    if (url === undefined) throw new Error(`No hub URL in: ${command}`);
    const method = /-X (\w+)/.exec(command)?.[1] ?? (command.includes('--data') ? 'POST' : 'GET');
    return { method, path: url.split('?')[0] };
  });
}

/** The route a call is of: a variable stands for a parameter. */
function routeOf({ method, path: called }: Call): string | undefined {
  const parts = called.split('/');
  return Object.keys(routeAccess).find((key) => {
    const [verb, route] = key.split(' ');
    const wanted = route.split('/');
    return verb === method && wanted.length === parts.length
      && wanted.every((part, i) => (part.startsWith(':') ? parts[i] !== '' : part === parts[i]));
  });
}

const examples = (text: string): Array<[string, string]> => (
  [...text.matchAll(/<!-- body: (.+?) -->\n```json\n([\s\S]*?)```/g)].map((match) => [match[1], match[2]])
);

describe('the /azt-mission skill', () => {
  it.each(['SKILL.md', 'references/unit-method.md'])('calls only routes the hub has (%s)', (file) => {
    const made = calls(read(file));
    expect(made.length).toBeGreaterThan(3);
    expect(made.filter((call) => routeOf(call) === undefined)).toEqual([]);
  });

  it('gives bodies the contract takes', () => {
    for (const [route, body] of examples(read('SKILL.md'))) {
      const definition = (contract as Record<string, RouteDefinition>)[route];
      expect(definition?.body, route).toBeDefined();
      expect(() => definition.body!.parse(JSON.parse(body)), route).not.toThrow();
    }
  });

  it('shows a body for everything it sends one to', () => {
    const shown = new Set(examples(read('SKILL.md')).map(([route]) => route));
    const sending = calls(read('SKILL.md')).filter((call) => call.method === 'POST' && !call.path.endsWith('/stop'));
    expect(sending.length).toBeGreaterThan(0);
    expect(sending.map((call) => routeOf(call)!).filter((route) => !shown.has(route))).toEqual([]);
  });
});

describe('what the /azt-mission skill tells the person', () => {
  const text = read('SKILL.md');
  /** The `jq` of the preview: what is shown before the one agreement. */
  const shown = /workflow-runs\/preview"[\s\S]*?\| jq '([\s\S]*?)'\n```/.exec(text)![1];

  it('sends them to where all of an outside text is shown, and leaves such a start to that screen', () => {
    // A sub-thread's own page does not show the text: the start screen does, with a check for each.
    expect(text).not.toContain('サブスレッドを開き、');
    expect(text).toContain('「ワークフローを始める」→「まとめて進める」→ 対象を選ぶ');
    expect(text).toContain('始めるのも画面でしてもらう');
    expect(text).not.toContain('画面で全文を読んだうえで');
  });

  it('shows what is made of the work from before, and how to say otherwise', () => {
    for (const field of ['.resume.verdict', '.resume.changed', '.resume.choices']) expect(shown).toContain(field);
    expect(text).toContain('"previous"');
    expect(text).toContain('引き継ぐ（動かさない）件');
  });

  it('shows where the PR goes', () => {
    expect(shown).toContain('.target.targetBranch');
  });

  it('shows why a call was refused', () => {
    // `curl -f` prints nothing of a refusal.
    expect(text).not.toMatch(/curl -s?f|curl -[a-z]*f /);
    for (const block of [...text.matchAll(/```bash\n([\s\S]*?)```/g)].map((match) => match[1])) {
      if (block.includes('%{http_code}')) continue;
      expect(block).toMatch(/\berror\b/);
    }
  });

  it('gives every value to be put in on the screen, after switching to the screen that has it', () => {
    for (const label of ['まとめた後の依頼文（後のステップに渡ります）', 'このサブスレッドの依頼文', 'これが終わってから', '同時に進める数', '元の枝', '前の作業の扱い']) {
      expect(text).toContain(`**${label}`);
    }
    expect(text).toContain('設定 → 外観 → 「画面」→「新しい画面（作成中）」');
  });

  it('sends nothing for an issue `gh` could not read', () => {
    const block = [...text.matchAll(/```bash\n([\s\S]*?)```/g)].map((match) => match[1]).find((each) => each.includes('gh issue view'))!;
    expect(block).toMatch(/ISSUE_JSON=\$\(gh issue view [^\n]*\) \|\| \{[^\n]*exit 1; \}/);
    expect(block).toContain('from-issue');
    expect(text).toContain('`thread_not_found`');
  });
});
