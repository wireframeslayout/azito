// Run as its own process by wikiCrash.test.ts: performs one change and kills itself (SIGKILL) at the named stage of it.
import { openWiki, OPERATOR, runGitSpec } from './wikiFixture';
import { WikiFiles } from '../WikiFiles';
import type { ProposalInput } from '../wikiTypes';
import { dirname, join } from 'node:path';
import { writeFileSync } from 'node:fs';

// `answerId`: of a held answer that the apply is the giving of.
const [dir, stage, action, id, answerId = null] = process.argv.slice(2);
const die = (): never => {
  process.kill(process.pid, 'SIGKILL');
  throw new Error('unreachable');
};
let armed = false;

class DyingFiles extends WikiFiles {
  override write(relativePath: string, content: string | null): void {
    if (armed && stage === 'before-write') die();
    if (armed && stage === 'half-written') {
      // Page files are replaced in one step: what a death during the write leaves is the temporary file.
      writeFileSync(join(dir, 'wiki', dirname(relativePath), '.tmp-cut'), content!.slice(0, 10));
      die();
    }
    super.write(relativePath, content);
  }
}

async function main(): Promise<void> {
  const wiki = openWiki(dir, {
    files: new DyingFiles(join(dir, 'wiki')),
    run: async (spec) => {
      const command = armed ? spec.args.find((a) => a === 'hash-object' || a === 'update-ref') : undefined;
      if (command === 'hash-object' && stage === 'before-add') die();
      if (command === 'update-ref' && stage === 'before-commit') die();
      const result = await runGitSpec(spec);
      if (command === 'update-ref' && stage === 'after-commit') die();
      return result;
    },
  });
  await wiki.init();
  armed = true;
  if (action === 'apply') await wiki.changes.apply(OPERATOR, Number(id), { revision: 1 }, answerId);
  else if (action === 'auto') await wiki.changes.propose(OPERATOR, JSON.parse(id) as ProposalInput);
  else await wiki.pages.revert(OPERATOR, Number(id));
  process.exit(3); // the stage was never reached
}

void main();
