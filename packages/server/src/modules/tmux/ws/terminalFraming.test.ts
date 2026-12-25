import { describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'events';
import { webSockets } from '@azito/contract';
import { receiveFrom, type TerminalInput } from './terminalFraming';
import { MisaoTerminalStream } from '../misao/MisaoTerminalStream';
import { handleAgentTerminal } from './agentTerminalHandler';

function input(over: Partial<TerminalInput> = {}) {
  const stream = Object.assign(new EventEmitter(), { write: vi.fn(), resize: vi.fn(), close: vi.fn() });
  const ws = { send: vi.fn() };
  return { stream, ws, input: { ws: ws as never, framing: 'split' as const, stream, refusal: () => null, ...over } };
}

const resize = (cols: unknown, rows: unknown) => JSON.stringify({ type: 'resize', cols, rows });

describe('split framing', () => {
  it('writes binary frames as the bytes they are', () => {
    const t = input();
    const frames = [Buffer.from([0xe3]), Buffer.from([0x81, 0x82]), Buffer.from([0xff])];
    for (const frame of frames) receiveFrom(t.input, frame, true);
    expect(t.stream.write.mock.calls.map(([data]) => data)).toEqual(frames);
  });

  it('refuses a size a terminal cannot have', () => {
    const t = input();
    for (const [cols, rows] of [[0, 24], [80, -1], [1.5, 24], [80, 1e9]]) receiveFrom(t.input, resize(cols, rows), false);
    expect(t.stream.resize).not.toHaveBeenCalled();
    expect(t.ws.send).toHaveBeenCalledTimes(4);
  });

  it('answers a resize the stream throws on, and throws nothing', () => {
    const t = input();
    t.stream.resize.mockImplementation(() => { throw new Error('ioctl failed'); });
    expect(() => receiveFrom(t.input, resize(80, 24), false)).not.toThrow();
    expect(t.ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'error', message: 'ioctl failed' }));
  });

  it('a misao pane gets the bytes as they are, UTF-8 or not', async () => {
    const request = vi.fn().mockResolvedValue({});
    const client = { request, onNotification: vi.fn(), onStateChange: vi.fn(), subscribeEvents: vi.fn().mockResolvedValue(undefined), close: vi.fn() };
    const stream = await MisaoTerminalStream.open({ client, paneId: 'p', clientId: 'c', cols: 80, rows: 24 } as never);
    const frames = [[0xe3], [0x81, 0x82], [0xff]].map((bytes) => Buffer.from(bytes));
    for (const frame of frames) receiveFrom(input({ stream: stream as never }).input, frame, true);
    stream.write('ls');
    const written = request.mock.calls.filter(([method]) => method === 'pane.write').map(([, params]) => params);
    expect(written.map((p) => p.dataB64 && Buffer.from(p.dataB64, 'base64'))).toEqual([...frames, undefined]);
    expect(written.at(-1)).toMatchObject({ data: 'ls' });
  });
});

describe('terminal socket contract', () => {
  it('takes a window without a server', () => {
    for (const mode of ['terminal', 'terminal-split'] as const) {
      const query = { windowId: '3', token: 't', ...(mode === 'terminal-split' && { frames: 'split' }) };
      expect(webSockets[mode].query.safeParse(query).success).toBe(true);
    }
  });
});

describe('the agent side', () => {
  it('writes a binary frame from the hub as it is, a resize message included', async () => {
    const t = input();
    const ws = Object.assign(new EventEmitter(), { readyState: 1, OPEN: 1, send: vi.fn(), ping: vi.fn(), close: vi.fn() });
    handleAgentTerminal(ws as never, {} as never, 0 as never, 80, 24, { openTerminal: async () => t.stream } as never);
    await vi.waitFor(() => expect(ws.listenerCount('message')).toBe(1));
    ws.emit('message', Buffer.from(resize(90, 20)), true);
    ws.emit('message', Buffer.from(resize(90, 20)), false);
    expect(t.stream.write.mock.calls).toEqual([[Buffer.from(resize(90, 20))]]);
    expect(t.stream.resize).toHaveBeenCalledWith(90, 20);
    ws.emit('close');
  });
});
