import type { Plugin } from 'vite';

/** zod, and the contract that is made of it: the screens take their types only (`import type`). */
const FORBIDDEN = /[\\/](node_modules[\\/](zod|@azito[\\/]contract)|packages[\\/]contract)[\\/]/;

export function forbiddenModules(moduleIds: string[]): string[] {
  return moduleIds.filter((id) => FORBIDDEN.test(id));
}

/** Fails the build when the bundle holds them, however they got in (a subpath, a re-export, a dependency). */
export function forbidContractInBundle(): Plugin {
  return {
    name: 'azito-forbid-contract-in-bundle',
    generateBundle(_options, bundle) {
      const found = Object.values(bundle).flatMap((output) => (output.type === 'chunk' ? forbiddenModules(Object.keys(output.modules)) : []));
      if (found.length) this.error(`zod / @azito/contract must not be bundled (use \`import type\`): ${found.join(', ')}`);
    },
  };
}
