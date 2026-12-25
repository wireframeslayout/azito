// An agent server whose harness is older than conversations would have its hooks report a headless conversation as a pane's:
// nothing is started there until it is updated.
import { describe, expect, it } from 'vitest';
import { FileOpsError, type IFileOps } from '../../shared/fs/fileOps';
import { assertHarnessKnowsConversations } from './harnessGate';

function files(hook: string | null): IFileOps {
  return {
    platform: 'linux',
    realpath: async () => '/home/u',
    read: async (file: string) => {
      expect(file).toBe('/home/u/.azito/harness-x/hooks/azito-activity.sh');
      if (hook === null) throw new FileOpsError('NOT_FOUND', 'no file');
      return { data: Buffer.from(hook) };
    },
  } as unknown as IFileOps;
}

describe('assertHarnessKnowsConversations', () => {
  it('passes with the hooks that leave conversations alone, and where no hooks are installed', async () => {
    await expect(assertHarnessKnowsConversations(files('[ -n "$AZITO_HEADLESS_SESSION" ] && exit 0'), 'x', 's')).resolves.toBeUndefined();
    await expect(assertHarnessKnowsConversations(files(null), 'x', 's')).resolves.toBeUndefined();
  });

  it('refuses older hooks, saying what to do', async () => {
    await expect(assertHarnessKnowsConversations(files('echo hi'), 'x', 's')).rejects.toMatchObject({ status: 409, code: 'harness_outdated' });
  });
});
