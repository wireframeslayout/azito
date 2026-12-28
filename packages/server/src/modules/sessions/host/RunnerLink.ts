import net from 'net';
import type { Duplex } from 'stream';
import { createLineReader } from '../../../shared/sessionRunner/ndjson';
import { newNonce, proof, proofMatches } from '../../../shared/sessionRunner/handshake';
import type { HubMessage, OutputRecord, ReceiptOutcome, RunnerCommand, RunnerMessage, RunnerWork } from '../../../shared/sessionRunner/protocol';

export type Welcome = Extract<RunnerMessage, { type: 'welcome' }>;

export interface Receipt {
  outcome: ReceiptOutcome;
  reason?: string;
}

export interface RunnerLinkHandlers {
  onRecord(record: OutputRecord): void;
  onPartial(data: Record<string, unknown>): void;
  onSettings(launchSignature: string): void;
  onWork(work: RunnerWork): void;
  onClose(): void;
}

export interface RunnerAuth {
  key: string;
  dbGeneration: number;
  sessionGeneration: number;
  afterSeq: number;
}

/** Nothing answers at the endpoint: no runner is listening there (it may still be starting, or be gone). */
export class RunnerUnreachableError extends Error {}

/** Something answers but does not take this hub: another key, or another generation. */
export class RunnerRefusedError extends Error {
  constructor(readonly reason: string) {
    super(`The session runner refused the connection: ${reason}`);
  }
}

const HANDSHAKE_TIMEOUT_MS = 5000;

/** The hub's end of one connection to a runner. */
export class RunnerLink {
  private readonly waiting = new Map<string, { resolve(receipt: Receipt): void; reject(err: Error): void }>();
  private closed = false;

  private constructor(private readonly socket: Duplex) {}

  /** Connects to a runner of this machine. */
  static connect(endpoint: string, auth: RunnerAuth, handlers: RunnerLinkHandlers): Promise<{ link: RunnerLink; welcome: Welcome }> {
    const socket = net.createConnection(endpoint);
    return RunnerLink.open(socket, auth, handlers, (hello) => socket.on('connect', hello));
  }

  /** Speaks to a runner over a pipe that is open already (an agent server's relay). */
  static over(stream: Duplex, auth: RunnerAuth, handlers: RunnerLinkHandlers): Promise<{ link: RunnerLink; welcome: Welcome }> {
    // The far end going away only ends the reading side of such a pipe.
    stream.on('end', () => stream.destroy());
    return RunnerLink.open(stream, auth, handlers, (hello) => hello());
  }

  private static open(
    socket: Duplex, auth: RunnerAuth, handlers: RunnerLinkHandlers, whenOpen: (hello: () => void) => void,
  ): Promise<{ link: RunnerLink; welcome: Welcome }> {
    return new Promise((resolve, reject) => {
      const link = new RunnerLink(socket);
      const nonce = newNonce();
      let welcomed = false;
      const fail = (err: Error): void => {
        socket.destroy();
        reject(err);
      };
      const timer = setTimeout(() => fail(new RunnerUnreachableError('The session runner did not answer')), HANDSHAKE_TIMEOUT_MS);
      const handle = (message: RunnerMessage): void => {
        if (welcomed) return link.receive(message, handlers);
        if (message.type === 'refused') return fail(new RunnerRefusedError(message.reason));
        if (message.type === 'welcome') {
          welcomed = true;
          clearTimeout(timer);
          return resolve({ link, welcome: message });
        }
        if (message.type !== 'challenge' || !proofMatches(proof(auth.key, 'runner', nonce, message.nonce), message.mac)) {
          return fail(new RunnerRefusedError('bad_runner_proof'));
        }
        const { dbGeneration, sessionGeneration, afterSeq } = auth;
        link.send({ type: 'auth', mac: proof(auth.key, 'hub', message.nonce, nonce), dbGeneration, sessionGeneration, afterSeq });
      };
      socket.on('data', createLineReader((value) => handle(value as unknown as RunnerMessage), () => socket.destroy()));
      socket.on('error', (err) => {
        if (!welcomed) fail(new RunnerUnreachableError(err.message));
      });
      socket.on('close', () => {
        clearTimeout(timer);
        if (!welcomed) return reject(new RunnerUnreachableError('The session runner closed the connection'));
        link.dropped();
        handlers.onClose();
      });
      whenOpen(() => link.send({ type: 'hello', nonce }));
    });
  }

  /** Resolves with the runner's receipt; rejects when the connection ends first (whether it was taken is then unknown). */
  command(command: RunnerCommand): Promise<Receipt> {
    if (this.closed) return Promise.reject(new RunnerUnreachableError('The connection to the session runner is closed'));
    return new Promise((resolve, reject) => {
      this.waiting.set(command.id, { resolve, reject });
      this.send({ type: 'command', command });
    });
  }

  respond(requestId: string, response: Record<string, unknown>): void {
    this.send({ type: 'respond', requestId, response });
  }

  /** Asks for a title: best effort, and gone with the connection if it does not arrive. */
  title(requestId: string, text: string): void {
    this.send({ type: 'title', requestId, text });
  }

  /** Resolves when the runner says whether `claude` follows the mode; rejects when the connection ends first. */
  setPermissionMode(id: string, mode: string, launchSignature: string): Promise<Receipt> {
    if (this.closed) return Promise.reject(new RunnerUnreachableError('The connection to the session runner is closed'));
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.send({ type: 'permission_mode', id, mode, launchSignature });
    });
  }

  ack(seq: number): void {
    this.send({ type: 'ack', seq });
  }

  /** `ifIdle`: the runner ignores it while a turn, a request or a background task is open; `keepSchedules`: while anything is scheduled. */
  shutdown(ifIdle = false, keepSchedules = false): void {
    this.send({ type: 'shutdown', ...(ifIdle ? { ifIdle } : {}), ...(keepSchedules ? { keepSchedules } : {}) });
  }

  close(): void {
    this.socket.destroy();
  }

  private send(message: HubMessage): void {
    if (!this.socket.destroyed && this.socket.writable) this.socket.write(`${JSON.stringify(message)}\n`);
  }

  private receive(message: RunnerMessage, handlers: RunnerLinkHandlers): void {
    if (message.type === 'record') handlers.onRecord(message.record);
    else if (message.type === 'partial') handlers.onPartial(message.data);
    else if (message.type === 'work') handlers.onWork(message.work);
    else if (message.type === 'settings') handlers.onSettings(message.launchSignature);
    else if (message.type === 'receipt') {
      this.waiting.get(message.id)?.resolve({ outcome: message.outcome, reason: message.reason });
      this.waiting.delete(message.id);
    }
  }

  private dropped(): void {
    this.closed = true;
    for (const { reject } of this.waiting.values()) reject(new RunnerUnreachableError('The session runner went away before it answered'));
    this.waiting.clear();
  }
}
