import type { WebSocket } from 'ws';
import type { TerminalControlMessage, TerminalErrorMessage } from '@azito/contract';
import type { ITerminalStream } from '../../servers/transport/ServerTransport';

/**
 * How `/ws` terminal mode carries the terminal. `mixed` (the form every client used so far): text frames both ways, input
 * and control told apart by trying to read a frame as `{"type":"resize"}`. `split` (`frames=split`): binary frames are the
 * terminal's bytes, both ways; text frames are JSON control messages only, so nothing typed can be taken for one.
 */
export type TerminalFraming = 'mixed' | 'split';

export function sendOutput(ws: WebSocket, framing: TerminalFraming, data: string): void {
  if (framing === 'split') ws.send(Buffer.from(data), { binary: true });
  else ws.send(data);
}

export function sendFailure(ws: WebSocket, framing: TerminalFraming, message: string): void {
  if (framing === 'split') ws.send(JSON.stringify({ type: 'error', message } satisfies TerminalErrorMessage));
  else ws.send(`\r\n${message}\r\n`);
}

/** What a terminal can be resized to: node-pty throws on anything else. */
function isDimension(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 65535;
}

function parseControl(text: string): TerminalControlMessage | null {
  try {
    const parsed = JSON.parse(text) as Partial<TerminalControlMessage> | null;
    if (parsed?.type === 'resize' && isDimension(parsed.cols) && isDimension(parsed.rows)) return parsed as TerminalControlMessage;
  } catch {
    // Not JSON: not a control message. The caller refuses it.
  }
  return null;
}

/** What the input of one socket goes to. */
export interface TerminalInput {
  ws: WebSocket;
  framing: TerminalFraming;
  stream: ITerminalStream;
  /** Why input is refused right now, or null. A resize is not input. */
  refusal: () => string | null;
}

function typeInto({ ws, framing, stream, refusal }: TerminalInput, data: string | Buffer): void {
  const reason = refusal();
  if (reason === null) stream.write(data);
  else sendFailure(ws, framing, reason);
}

function receiveMixed(input: TerminalInput, text: string): void {
  try {
    const parsed = JSON.parse(text);
    if (parsed.type === 'resize') {
      input.stream.resize(parsed.cols, parsed.rows);
      return;
    }
  } catch {
    // not JSON — pass through as raw input
  }
  typeInto(input, text);
}

function receiveControl({ ws, framing, stream }: TerminalInput, text: string): void {
  const control = parseControl(text);
  if (!control) return sendFailure(ws, framing, 'unknown control message');
  try {
    stream.resize(control.cols, control.rows);
  } catch (err) {
    // A pty that is closing refuses too: thrown out of the message listener, it would end the hub.
    sendFailure(ws, framing, err instanceof Error ? err.message : String(err));
  }
}

/** Passes what the client sends to the terminal. */
export function receiveFrom(input: TerminalInput, frame: Buffer | string, isBinary: boolean): void {
  if (input.framing === 'mixed') return receiveMixed(input, frame.toString());
  if (isBinary) return typeInto(input, typeof frame === 'string' ? Buffer.from(frame) : frame);
  receiveControl(input, frame.toString());
}
