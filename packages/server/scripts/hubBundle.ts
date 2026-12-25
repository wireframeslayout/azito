// How `azito-hub.cjs` is bundled: the release build and the check of its output (`smoke-hub-output.ts`) use the same.
import path from 'path';
import type { BuildOptions } from 'esbuild';

export function hubBundleOptions(serverRoot: string, outfile: string): BuildOptions {
  const packages = path.resolve(serverRoot, '..');
  return {
    entryPoints: [path.join(serverRoot, 'src', 'main.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    outfile,
    external: ['better-sqlite3', 'node-pty', 'ssh2', 'cpu-features', 'playwright'],
    alias: { '@azito/shared': path.join(packages, 'shared/src/index.ts'), '@azito/contract': path.join(packages, 'contract/src/index.ts') },
    logLevel: 'warning',
  };
}
