// Practises the move to the current database generation on a copy of a database, and reports numbers and pass/fail only.
//
//   npx -w packages/server tsx scripts/rehearse-migration.ts --source <data.db> --work-dir <dir> [--master-key <file>]
//
// The source is opened read-only. Copies are written under --work-dir only, readable by their owner, and removed at the end.
// A database that holds encrypted values needs its master key (--master-key, or AZITO_MASTER_KEY); none is ever made.
import path from 'path';
import { parseArgs } from 'util';
import { initSecretBox } from '../src/shared/crypto/SecretBox';
import { createSecretFileGuard } from '../src/shared/os/secretFileGuard';

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { source: { type: 'string' }, 'work-dir': { type: 'string' }, 'master-key': { type: 'string' } } });
  const { source, 'work-dir': workDir, 'master-key': masterKey } = values;
  if (!source || !workDir) throw new Error('usage: rehearse-migration --source <data.db> --work-dir <dir> [--master-key <file>]');
  const guard = createSecretFileGuard(process.platform, process.env);
  if (masterKey) initSecretBox(path.resolve(masterKey), guard);
  // An old migration can export files; nothing may land outside the work folder. It reads this when the migrations are loaded.
  process.env.AZITO_SIDEKICKS_DIR = path.join(path.resolve(workDir), 'sidekicks');
  const { formatReport, rehearseGeneration } = await import('../src/shared/db/generation/rehearsal');
  const report = await rehearseGeneration({ source: path.resolve(source), workDir: path.resolve(workDir), secretFileGuard: guard });
  console.log(formatReport(report));
  process.exitCode = report.passed ? 0 : 1;
}

void main().catch((err: unknown) => {
  console.error((err as Error).message);
  process.exitCode = 1;
});
