// A Windows agent holds no conversations: asked what it holds, it says so instead of refusing.
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { AgentRunners, type AgentRunnersDeps } from './agentRunners';
import runnerRoutes from './runnerRoutes';

describe('a Windows agent', () => {
  it('holds no conversation files', async () => {
    const app = Fastify();
    await app.register(runnerRoutes, { runners: new AgentRunners({ hostEnv: { platform: 'win32' } } as unknown as AgentRunnersDeps) });
    const answer = await app.inject({ method: 'POST', url: '/api/runners/stored', payload: { hubId: '00000000-0000-4000-8000-000000000000', dbGeneration: 2 } });
    expect(answer.json()).toEqual({ sessionIds: [] });
    expect(answer.statusCode).toBe(200);
    await app.close();
  });
});
