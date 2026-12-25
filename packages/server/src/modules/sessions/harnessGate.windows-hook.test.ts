// A Windows host runs the Node hook, not the shell ones: that is the file that has to know conversations.
import { describe, expect, it } from 'vitest';
import type { IFileOps } from '../../shared/fs/fileOps';
import { assertHarnessKnowsConversations } from './harnessGate';

const files = (hooks: Record<string, string>): IFileOps => ({
  platform: 'win32',
  realpath: async () => 'C:\\Users\\u',
  read: async (file: string) => ({ data: Buffer.from(hooks[file.split('\\').at(-1)!] ?? '') }),
}) as unknown as IFileOps;

describe('the harness of a Windows host', () => {
  it('is judged by the hook it runs', async () => {
    await expect(assertHarnessKnowsConversations(files({ 'azito-hook.mjs': 'process.env.AZITO_HEADLESS_SESSION', 'azito-activity.sh': 'echo' }), '', 'w')).resolves.toBeUndefined();
    await expect(assertHarnessKnowsConversations(files({ 'azito-hook.mjs': 'old', 'azito-activity.sh': 'AZITO_HEADLESS_SESSION' }), '', 'w')).rejects.toMatchObject({ code: 'harness_outdated' });
  });
});
