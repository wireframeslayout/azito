// Run as its own process by wikiCrash.test.ts: performs one change and kills itself (SIGKILL) at the named stage of it.
import { openWiki, OPERATOR, runGitSpec } from './wikiFixture';
import { WikiFiles } from '../WikiFiles';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';

const [dir, stage, action, id] = process.argv.slice(2);
const die = (): never => {
  process.kill(process.pid, 'SIGKILL');
  throw new Error('unreachable');
};
let armed = false;

class DyingFiles extends WikiFiles {
  override write(relativePath: string, content: string | null): void {
    if (armed && stage === 'before-write') die();
    if (armed && stage === 'half-written') {
      writeFileSync(join(dir, 'wiki', relativePath), content!.slice(0, 10));
      die();
    }
    super.write(relativePath, content);
  }
}

async function main(): Promise<void> {
  const wiki = openWiki(dir, {
    files: new DyingFiles(join(dir, 'wiki')),
    run: async (spec) => {
      const command = armed ? spec.args.find((a) => a === 'add' || a === 'commit') : undefined;
      if (command === 'add' && stage === 'before-add') die();
      if (command === 'commit' && stage === 'before-commit') die();
      const result = await runGitSpec(spec);
      if (command === 'commit' && stage === 'after-commit') die();
      return result;
    },
  });
  await wiki.init();
  armed = true;
  if (action === 'apply') await wiki.changes.apply(OPERATOR, Number(id));
  else await wiki.changes.revert(OPERATOR, Number(id));
  process.exit(3); // the stage was never reached
}

void main();
