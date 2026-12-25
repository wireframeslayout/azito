// `sessionLifecycle.test.ts` again, with the conversation's server reached as an agent server (testing/agentServer.ts).
import { vi } from 'vitest';
import './sessionLifecycle.test';

// Hoisted above the import: the tests look at it while they are set up.
vi.hoisted(() => { process.env.AZITO_SESSIONS_HOST = 'agent'; });
