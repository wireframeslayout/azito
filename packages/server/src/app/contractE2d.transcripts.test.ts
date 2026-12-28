// What the transcript routes (chat) answered before they moved onto the contract (#776). The snapshot is from that code. The
// conversation files, the panes and the question monitor are stubs.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import transcriptsRoutes, { type TranscriptsRouteOptions } from '../modules/transcripts/routes';
import { AgentUnreachableError } from '../modules/servers/transport/AgentUnreachableError';
import { TranscriptAgentOutdatedError } from '../modules/transcripts/sources/AgentTranscriptSource';
import { bodyVariants, recordResponses, type Call } from '../test/recordResponses';

const SID = '11111111-1111-1111-1111-111111111111';
const FINGERPRINT = 'f'.repeat(64);
const entry = { uuid: 'u1', type: 'assistant', timestamp: '2026-01-01T00:00:00Z', blocks: [{ kind: 'text', text: 't' }], model: 'm' };
const question = {
  uuid: 'u2', type: 'interaction', timestamp: null, blocks: [],
  interaction: { kind: 'question', source: { origin: 'tool', name: 'AskUserQuestion' }, fields: [{ id: 'a', label: 'q', input: 'select', options: [{ value: '1', label: 'x' }] }], outcome: 'answered', answers: [{ fieldId: 'a', value: '1' }] },
};
const picker = { header: 'h', question: 'q', options: [{ number: 1, label: 'a', description: null }], shape: 'single_select', fingerprint: FINGERPRINT };
const pending = { generation: 1, openedAt: 3, toolUseId: 'toolu_01', content: undefined, contentIssue: undefined, screen: picker, blocker: null, isAnswerSet: false, paneIndex: 1 };

const read = { entries: [entry, question], nextOffset: 10, truncated: false, startOffset: 0, hasOlder: false };
const source = {
  agentType: 'claude',
  listSessions: async () => [{ sessionId: SID, agentType: 'claude', projectDir: 'p', cwd: null, mtimeMs: 2, sizeBytes: 3, preview: 'v' }],
  readSession: async (id: string) => (id === SID ? read : null),
  readSessionBefore: async (id: string) => (id === SID ? { entries: [entry], prevOffset: 0, hasOlder: false } : null),
  getSessionTailState: async () => ({ state: 'in_progress', lastEntryTimestampMs: null }),
  listSubagents: async (id: string) => (id === SID ? [{ id: 'a1', name: 'n', description: 'd', agentType: 't', model: null, status: 'finished', toolUseId: null, startedAtMs: null }] : null),
  readSubagent: async (id: string, agent: string, _offset?: number, before?: number) => {
    if (agent === 'gone') return null;
    if (agent === 'down') throw new AgentUnreachableError('box', 'unreachable');
    if (agent === 'old') throw new TranscriptAgentOutdatedError('box');
    return before === undefined ? read : { entries: [], prevOffset: 0, hasOlder: false };
  },
};

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify();
  const sources = [source];
  await app.register(transcriptsRoutes, {
    sources,
    sourceProvider: { forServer: () => sources },
    serverRepo: { findByName: (name: string) => (name === 'local' ? { name: 'local', type: 'local' } : null) },
    windowRepo: {
      findById: (id: number) => {
        if (id > 3) return null;
        return { id, serverName: id === 3 ? 'gone' : 'local', workerType: id === 2 ? 'codex' : 'claude', agentSessionId: SID };
      },
    },
    transcriptPaneService: {
      listPaneCandidates: async (id: string) => (id === SID ? { cwd: '/w', panes: [{ paneId: '%1', sessionName: 's', windowIndex: 0, windowName: 'w', paneIndex: 1, currentPath: '/w', currentCommand: 'claude', cwdMatch: true }] } : null),
      sendInput: async (id: string, _pane: string, text: string) => {
        if (id !== SID) return 'session_not_found';
        if (text === 'shell') return { code: 'worker_exited_to_shell', error: 'The pane is at a shell prompt.' };
        return 'ok';
      },
      sendSignal: async (_s: unknown, id: string) => (id === SID ? 'ok' : 'pane_not_found'),
    },
    windowSessionResolver: {
      resolve: async (w: { id: number }) => (w.id === 1
        ? { resolved: true, agentType: 'claude', sessionId: SID, paneId: '%1', agentDetected: true }
        : { resolved: false, reason: 'no_recent_session', agentDetected: false }),
    },
    windowInputService: {
      sendInput: async (_w: number, pane: string) => (pane === '%9' ? 'pane_not_found' : 'ok'),
      sendSignal: async (_w: number, pane: string) => (pane === '%9' ? 'pane_not_found' : 'ok'),
      resolvePaneIndex: async (_w: number, pane: string) => (pane === '%9' ? 'pane_not_found' : 1),
      verifyAnswerScreen: async (_w: number, _p: string, fingerprint: string) => (fingerprint === FINGERPRINT ? { kind: 'ok' } : { kind: 'changed', screen: picker }),
      sendAnswerKey: async () => 'ok',
      probeQuestionScreen: async () => ({ kind: 'shown', screen: picker }),
      findPickerScreen: async () => ({ kind: 'absent' }),
    },
    interactionMonitor: {
      getPendingSnapshot: (id: number) => (id === 1 ? pending : undefined),
      isAnswerClaimable: (_w: number, claim: { toolUseId?: string }) => claim.toolUseId !== 'toolu_other',
      applyScreenProbe: () => {}, closeIfPickerSeen: () => 'closed', notePickerSeen: () => true,
      claimPendingAnswer: () => ({ restore: () => {} }), holdForAnswer: () => null,
      closeQuestion: () => {}, recordRecoveredQuestion: () => {},
    },
    isNotice: () => false,
    attachmentFoldersOfWindow: () => [],
    composeReferences: (text: string) => ({ text }),
  } as unknown as TranscriptsRouteOptions);
});
afterAll(() => app.close());

const t = `/api/transcripts/claude/${SID}`;
const other = '22222222-2222-2222-2222-222222222222';
const sub = `/api/transcripts/windows/1/subagents`;
const input = { windowId: 1, paneId: '%1', text: 'hi' };
const signal = { windowId: 1, paneId: '%1' };
const CALLS: Call[] = [
  ['GET', '/api/transcripts'],
  ['GET', '/api/transcripts?agent=codex'],
  ['GET', '/api/transcripts/resolve-window?windowId=1'],
  ['GET', '/api/transcripts/resolve-window?windowId=2'],
  ['GET', '/api/transcripts/resolve-window?windowId=9'],
  ['GET', '/api/transcripts/resolve-window'],
  ['GET', `${sub}`],
  ['GET', `${sub}?sessionId=zz`],
  ['GET', '/api/transcripts/windows/2/subagents'],
  ['GET', '/api/transcripts/windows/9/subagents'],
  ['GET', '/api/transcripts/windows/0/subagents'],
  ['GET', `${sub}/a1/entries?sessionId=${SID}`],
  ['GET', `${sub}/a1/entries?sessionId=${SID}&before=5`],
  ['GET', `${sub}/a1/entries?sessionId=${SID}&before=5&offset=1`],
  ['GET', `${sub}/a1/entries?sessionId=${other}`],
  ['GET', `${sub}/a1/entries`],
  ['GET', `${sub}/gone/entries?sessionId=${SID}`],
  ['GET', `${sub}/down/entries?sessionId=${SID}`],
  ['GET', `${sub}/old/entries?sessionId=${SID}`],
  ['GET', t],
  ['GET', `${t}?offset=1`],
  ['GET', `${t}?before=5`],
  ['GET', `${t}?before=5&offset=1`],
  ['GET', `${t}?offset=-1`],
  ['GET', `${t}?windowId=1`],
  ['GET', `${t}?windowId=2`],
  ['GET', `${t}?windowId=3`],
  ['GET', `${t}?windowId=9`],
  ['GET', `${t}?windowId=x`],
  ['GET', `/api/transcripts/claude/${other}`],
  ['GET', `/api/transcripts/zz/${SID}`],
  ['GET', `${t}/panes`],
  ['GET', `/api/transcripts/claude/${other}/panes`],
  ['GET', `/api/transcripts/codex/${SID}/panes`],
  ['POST', `${t}/input`, { paneId: '%1', text: 'hi' }],
  ['POST', `${t}/input`, { paneId: '%1', text: 'shell' }],
  ['POST', `${t}/input`, { paneId: 'zz', text: 'hi' }],
  ['POST', `${t}/input`, { paneId: '%1' }],
  ['POST', `/api/transcripts/claude/${other}/input`, { paneId: '%1', text: 'hi' }],
  ['POST', `/api/transcripts/codex/${SID}/input`, {}],
  ['POST', `${t}/signal`, { paneId: '%1', action: 'interrupt' }],
  ['POST', `${t}/signal`, { paneId: '%1', action: 'key', key: 'Escape' }],
  ['POST', `${t}/signal`, { paneId: '%1', action: 'key', key: 'x' }],
  ['POST', `${t}/signal`, { paneId: '%1', action: 'x' }],
  ['POST', `/api/transcripts/claude/${other}/signal`, { paneId: '%1', action: 'interrupt' }],
  ['POST', `/api/transcripts/zz/${SID}/signal`, {}],
  ['POST', '/api/transcripts/window-input', input],
  ['POST', '/api/transcripts/window-input', { ...input, windowId: 'x' }],
  ['POST', '/api/transcripts/window-input', { ...input, paneId: '%9' }],
  ['POST', '/api/transcripts/window-input', { ...input, text: '' }],
  ['POST', '/api/transcripts/window-signal', { ...signal, action: 'interrupt' }],
  ['POST', '/api/transcripts/window-signal', { ...signal, action: 'key', key: 'C-c' }],
  ['POST', '/api/transcripts/window-signal', { ...signal, action: 'x' }],
  ['POST', '/api/transcripts/window-signal', { ...signal, paneId: '%9', action: 'interrupt' }],
  ['POST', '/api/transcripts/window-signal', { ...signal, action: 'answer', key: '1', fingerprint: FINGERPRINT, toolUseId: 'toolu_01' }],
  ['POST', '/api/transcripts/window-signal', { ...signal, action: 'answer', key: '1', fingerprint: 'a'.repeat(64) }],
  ['POST', '/api/transcripts/window-signal', { ...signal, action: 'answer', key: '1', fingerprint: FINGERPRINT, toolUseId: 'toolu_other' }],
  ['POST', '/api/transcripts/window-signal', { ...signal, action: 'answer', key: '0' }],
  ['POST', '/api/transcripts/window-signal', { ...signal, action: 'answer_set', toolUseId: 'toolu_01', answers: [[1]] }],
  ['POST', '/api/transcripts/window-signal', { ...signal, action: 'answer_set' }],
  ['GET', `/api/transcripts/${SID}`],
  ['GET', `/api/transcripts/${other}`],
  ['GET', `/api/transcripts/${SID}/panes`],
  ['POST', `/api/transcripts/${SID}/input`, { paneId: '%1', text: 'hi' }],
];

describe('transcript routes', () => {
  it('answer as recorded', async () => {
    expect(await recordResponses(app, CALLS)).toMatchSnapshot();
  });

  it('treat unusual bodies the same', async () => {
    const calls = [
      ...bodyVariants('POST', '/api/transcripts/window-input'),
      ...bodyVariants('POST', '/api/transcripts/window-signal'),
      ...bodyVariants('POST', `${t}/input`),
      ...bodyVariants('POST', `${t}/signal`),
      ['POST', '/api/transcripts/window-input'] as Call,
      ['POST', '/api/transcripts/window-signal'] as Call,
      ['POST', `${t}/input`] as Call,
      ['POST', `${t}/signal`] as Call,
    ];
    expect(await recordResponses(app, calls)).toMatchSnapshot();
  });
});
