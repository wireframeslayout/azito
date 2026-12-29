import type net from 'net';
import { createLineReader } from '../shared/sessionRunner/ndjson';
import { newNonce, proof, proofMatches } from '../shared/sessionRunner/handshake';
import { RUNNER_FEATURE_PERMISSION_MODE, RUNNER_FEATURE_SCHEDULES_UNKNOWN, RUNNER_FEATURE_TITLE, type HubMessage, type RunnerMessage, type RunnerSpec } from '../shared/sessionRunner/protocol';
import type { Conversation } from './Conversation';
import type { OutputLog } from './OutputLog';

export interface HubServerDeps {
  spec: RunnerSpec;
  key: string;
  conversation: Conversation;
  output: OutputLog;
  /** False once a later runner was started for this conversation: no command is taken any more. */
  isCurrent(): boolean;
  shutdown(ifIdle: boolean, keepSchedules: boolean): void;
  /** A point where the fault tests end the runner. */
  beforeReceipt?(): void;
}

/** The hubs connected to the runner. Only one that proves the key and is of the same generation is heard. */
export class HubConnections {
  private readonly authed = new Set<net.Socket>();
  private readonly all = new Set<net.Socket>();
  /** When the last hub left (or the runner started): null while one is connected. */
  /** By `performance.now()`: a clock that is corrected (or a computer that slept) does not end the work of a hub just gone. */
  absentSince: number | null = performance.now();
  /** The spec's, until the permission mode of the running `claude` is changed. */
  private launchSignature: string;

  constructor(private readonly deps: HubServerDeps) {
    this.launchSignature = deps.spec.launchSignature;
    deps.conversation.listen({
      record: (record) => this.broadcast({ type: 'record', record }),
      partial: (data) => this.broadcast({ type: 'partial', data }),
      work: (work) => this.broadcast({ type: 'work', work }),
    });
  }

  accept(socket: net.Socket): void {
    this.all.add(socket);
    const serverNonce = newNonce();
    let clientNonce: string | null = null;
    const handle = (message: HubMessage): void => {
      if (this.authed.has(socket)) return this.handle(socket, message);
      if (message.type === 'hello' && clientNonce === null) {
        clientNonce = message.nonce;
        send(socket, { type: 'challenge', nonce: serverNonce, mac: proof(this.deps.key, 'runner', message.nonce, serverNonce) });
      } else if (message.type === 'auth' && clientNonce !== null) {
        this.admit(socket, message, proof(this.deps.key, 'hub', serverNonce, clientNonce));
      } else {
        socket.destroy();
      }
    };
    socket.on('data', createLineReader((value) => handle(value as unknown as HubMessage), () => socket.destroy()));
    socket.on('error', () => undefined);
    socket.on('close', () => {
      this.all.delete(socket);
      if (this.authed.delete(socket) && this.authed.size === 0) this.absentSince = performance.now();
    });
  }

  close(): void {
    for (const socket of this.all) socket.end();
  }

  private admit(socket: net.Socket, message: Extract<HubMessage, { type: 'auth' }>, expected: string): void {
    const { spec, conversation, output } = this.deps;
    const refuse = (reason: string): void => {
      send(socket, { type: 'refused', reason });
      socket.end();
    };
    if (!proofMatches(expected, message.mac)) return refuse('bad_key');
    if (message.dbGeneration !== spec.dbGeneration) return refuse('other_db_generation');
    if (message.sessionGeneration !== spec.sessionGeneration) return refuse('other_session_generation');
    this.authed.add(socket);
    this.absentSince = null;
    conversation.drain(false);
    send(socket, { type: 'welcome', busy: conversation.busy, lastSeq: output.seq, launchSignature: this.launchSignature, openRequests: conversation.requests, work: conversation.work, features: [RUNNER_FEATURE_TITLE, RUNNER_FEATURE_PERMISSION_MODE, RUNNER_FEATURE_SCHEDULES_UNKNOWN] });
    for (const record of output.after(message.afterSeq)) send(socket, { type: 'record', record });
  }

  private handle(socket: net.Socket, message: HubMessage): void {
    const { conversation, output } = this.deps;
    if (message.type === 'ack') output.ack(message.seq);
    else if (message.type === 'shutdown') this.deps.shutdown(message.ifIdle === true, message.keepSchedules === true);
    else if (message.type === 'respond') void conversation.respond(message.requestId, message.response);
    else if (message.type === 'title') conversation.title(message.requestId, message.text);
    else if (message.type === 'permission_mode') void this.changePermissionMode(socket, message);
    else if (message.type === 'command') {
      const { id } = message.command;
      if (!this.deps.isCurrent()) return send(socket, { type: 'receipt', id, outcome: 'rejected', reason: 'superseded' });
      void conversation.take(message.command).then((receipt) => {
        this.deps.beforeReceipt?.();
        send(socket, { type: 'receipt', id, ...receipt });
      });
    }
  }

  private async changePermissionMode(socket: net.Socket, { id, mode, launchSignature }: Extract<HubMessage, { type: 'permission_mode' }>): Promise<void> {
    const refused = await this.deps.conversation.setPermissionMode(id, mode);
    if (refused === null) {
      this.launchSignature = launchSignature;
      this.broadcast({ type: 'settings', launchSignature });
    }
    send(socket, { type: 'receipt', id, ...(refused === null ? { outcome: 'delivered' } : { outcome: 'rejected', reason: refused }) });
  }

  private broadcast(message: RunnerMessage): void {
    for (const socket of this.authed) send(socket, message);
  }
}

function send(socket: net.Socket, message: RunnerMessage): void {
  if (!socket.destroyed && socket.writable) socket.write(`${JSON.stringify(message)}\n`);
}
