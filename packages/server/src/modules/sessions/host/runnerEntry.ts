import path from 'path';
import { pathToFileURL } from 'url';

/**
 * The command that starts a runner. A release has it as one file beside the hub (`azito-runner.cjs`); a build of the source
 * (`dist/`) has the compiled module; a hub running from the source (tsx) loads tsx in the runner too.
 */
export function runnerCommand(releaseRoot: string | null, execPath: string = process.execPath): string[] {
  if (releaseRoot !== null) return [execPath, path.join(releaseRoot, 'azito-runner.cjs')];
  const fromSource = __filename.endsWith('.ts');
  const entry = path.resolve(__dirname, '../../../runner', fromSource ? 'main.ts' : 'main.js');
  return fromSource ? [execPath, '--import', pathToFileURL(require.resolve('tsx')).href, entry] : [execPath, entry];
}
