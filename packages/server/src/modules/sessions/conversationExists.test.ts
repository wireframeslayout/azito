// Whether a conversation has a file, asked before it is resumed or taken over: on an agent server too, its own folder is
// looked in, and "cannot look" is never "not there".
import { describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from '../servers/Server';
import type { AgentTransport } from '../servers/transport/AgentTransport';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import { HostTranscriptSourceProvider } from '../transcripts/sources/TranscriptSourceProvider';
import type { TranscriptSource } from '../transcripts/sources/TranscriptSource';
import { conversationFiles } from './conversationExists';
import type { Session } from './Session';

const session = { harness: 'claude', harnessSessionId: '12345678-1234-1234-1234-123456789abc', configDir: '/other/claude' } as Session;
const server = { name: 's', type: 'agent' } as ServerConfig;

function look(getJson: (url: string) => Promise<{ status: number; body: unknown }>) {
  return conversationFiles({
    transportFactory: {
      getTransport: () => ({ files: () => ({ platform: 'linux', stat: async () => ({}) }) }),
    } as unknown as TransportFactory,
    transcriptSourceProvider: new HostTranscriptSourceProvider(
      [{ agentType: 'claude' } as TranscriptSource],
      { getAgentTransport: () => ({ getJson } as unknown as AgentTransport) },
    ),
    claudeFolder: async () => { throw new Error('the folder is named'); },
  })(server, session);
}

describe('conversationFiles on an agent server', () => {
  it('looks in the conversation\'s folder', async () => {
    const getJson = vi.fn(async (_url: string) => ({ status: 200, body: { exists: true } as unknown }));
    await expect(look(getJson)).resolves.toBe(true);
    expect(getJson).toHaveBeenCalledWith(expect.stringContaining(`/exists-in?configDir=${encodeURIComponent('/other/claude')}`));
    await expect(look(async () => ({ status: 404, body: { error: 'session_not_found' } }))).resolves.toBe(false);
  });

  it('stops with agent_outdated when the agent cannot look there', async () => {
    await expect(look(async () => ({ status: 404, body: { error: 'Not Found' } }))).rejects.toMatchObject({ status: 409, code: 'agent_outdated' });
  });

  it('does not take files that may not be read for no file', async () => {
    await expect(look(async () => ({ status: 403, body: { error: 'transcript_unreadable' } }))).rejects.toThrow(/may not read/);
  });
});
