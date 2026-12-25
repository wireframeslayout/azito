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

function parseControl(text: string): TerminalControlMessage | null {
  try {
    const parsed = JSON.parse(text) as Partial<TerminalControlMessage> | null;
    if (parsed?.type === 'resize' && typeof parsed.cols === 'number' && typeof parsed.rows === 'number') return parsed as TerminalControlMessage;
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

function typeInto({ ws, framing, stream, refusal }: TerminalInput, text: string): void {
  const reason = refusal();
  if (reason === null) stream.write(text);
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

/** Passes what the client sends to the terminal. */
export function receiveFrom(input: TerminalInput, frame: Buffer | string, isBinary: boolean): void {
  const text = frame.toString();
  if (input.framing === 'mixed') return receiveMixed(input, text);
  if (isBinary) return typeInto(input, text);
  const control = parseControl(text);
  if (control) input.stream.resize(control.cols, control.rows);
  else sendFailure(input.ws, input.framing, 'unknown control message');
}
