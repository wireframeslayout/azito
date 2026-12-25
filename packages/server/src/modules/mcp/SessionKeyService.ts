// The key a conversation's agent presents to the hub. It is in the environment of `claude`, so every command claude runs can
// read it: it only opens the MCP endpoint (see routeAuth's strict classes), only for its own project's wiki, and only while
// the runner it was issued to holds the conversation. All of that is asked again at every request.
import crypto from 'node:crypto';
import type { Principal } from '../../shared/auth/Principal';
import { sessionKeyFormat, type SessionKeyVerifier } from '../../shared/auth/resolvePrincipal';
import type { Session } from '../sessions/Session';
import type { RevokeReason, SessionKeyRecord, SqliteSessionKeyRepository } from './SqliteSessionKeyRepository';

export const SESSION_KEY_LIFETIME_MS = 24 * 60 * 60_000;

export interface SessionKeyDeps {
  keys: SqliteSessionKeyRepository;
  findSession(id: number): Session | null;
  serverExists(name: string): boolean;
  /** Whether a runner holds this conversation now. */
  holdsRunner(sessionId: number): boolean;
  now(): Date;
}

const hashOf = (secret: string): Buffer => crypto.createHash('sha256').update(secret, 'utf8').digest();

export class SessionKeyService implements SessionKeyVerifier {
  constructor(private readonly deps: SessionKeyDeps) {}

  /** A new key for the runner about to start; the conversation's earlier ones stop working. */
  issue(session: Session, runnerInstance: number): string {
    const now = this.deps.now();
    const secret = crypto.randomBytes(32).toString('hex');
    this.deps.keys.revoke(session.id, 'replaced', now.toISOString());
    const id = this.deps.keys.insert({
      sessionId: session.id,
      generation: session.generation,
      runnerInstance,
      projectId: session.projectId,
      serverName: session.serverName,
      secretHash: hashOf(secret).toString('hex'),
      issuedAt: now.toISOString(),
      expiresAt: this.expiry(now),
    });
    return sessionKeyFormat.format(id, secret);
  }

  authenticate(keyId: number, secret: string): Principal | null {
    const key = this.deps.keys.find(keyId);
    if (!key || !matches(key.secretHash, secret)) return null;
    const now = this.deps.now();
    if (key.revokedAt !== null || key.expiresAt <= now.toISOString() || !this.isStillItsConversation(key)) return null;
    this.extend(key.sessionId, key.generation, key.runnerInstance);
    return { class: 'session', id: key.sessionId, projectId: key.projectId };
  }

  revoke(sessionId: number, reason: RevokeReason, runnerInstance: number | null = null): void {
    this.deps.keys.revoke(sessionId, reason, this.deps.now().toISOString(), runnerInstance);
  }

  /**
   * The expiry is for a runner that went without the hub noticing. So one the hub is connected to keeps its key however long
   * it works without calling a tool, and gets it back after the hub was away for longer than a key lasts.
   */
  extend(sessionId: number, generation: number, runnerInstance: number): void {
    this.deps.keys.extend(sessionId, generation, runnerInstance, this.expiry(this.deps.now()));
  }

  private expiry(now: Date): string {
    return new Date(now.getTime() + SESSION_KEY_LIFETIME_MS).toISOString();
  }

  private isStillItsConversation(key: SessionKeyRecord): boolean {
    const session = this.deps.findSession(key.sessionId);
    return session !== null
      && session.archivedAt === null
      && session.problem === null
      && session.generation === key.generation
      && session.runnerInstance === key.runnerInstance
      && session.projectId === key.projectId
      && session.serverName === key.serverName
      && this.deps.serverExists(key.serverName)
      && this.deps.holdsRunner(key.sessionId);
  }
}

function matches(storedHash: string, secret: string): boolean {
  const stored = Buffer.from(storedHash, 'hex');
  const provided = hashOf(secret);
  return stored.length === provided.length && crypto.timingSafeEqual(stored, provided);
}
