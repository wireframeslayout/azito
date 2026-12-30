import type { SqliteDatabase } from '../../shared/db/Database';
import type { HostProfile } from '../../shared/os/hostProfile';
import type { IServerRepository, ServerConfig } from './Server';
import { connectionOf } from './SqliteServerRepository';

/** Columns every database `azito rollback` may be run over has: a later one is not named here. */
const COLUMNS = 'name, type, host, host_platform, host_arch, agent_port, agent_token, mux_runtime, default_mux';

type NotRead = Exclude<keyof ServerConfig, keyof ReturnType<typeof connectionOf>>;

const NOT_READ: Record<NotRead, true> = {
  agentVersion: true, sshHost: true, sshHostFingerprint: true, isolationIntent: true, isolationVerifiedAt: true,
  isolationReport: true, isolationCleanupReport: true, maxChats: true, createdAt: true,
};

function asServer(row: Record<string, unknown>, hubHost: HostProfile | null): ServerConfig {
  const server = connectionOf(row, hubHost);
  for (const field of Object.keys(NOT_READ)) {
    Object.defineProperty(server, field, {
      enumerable: true,
      get: (): never => { throw new Error(`Server ${server.name}: ${field} was not read (only what reaching it takes)`); },
    });
  }
  return server as ServerConfig;
}

/**
 * The servers as far as reaching them takes, for a look at a database that may not have been migrated (`azito rollback`
 * before the upgraded hub ever started). Nothing else of a server is read, and asking for it throws.
 */
export function connectionServers(db: SqliteDatabase, hubHost: HostProfile | null): Pick<IServerRepository, 'findAll' | 'findByName'> {
  const select = (where: string, ...params: string[]): ServerConfig[] => (
    db.prepare(`SELECT ${COLUMNS} FROM servers WHERE type IN ('local', 'agent') AND ${where} ORDER BY created_at`)
      .all(...params) as Array<Record<string, unknown>>
  ).map((row) => asServer(row, hubHost));
  return {
    findAll: () => select('1'),
    findByName: (name) => select('name = ?', name)[0] ?? null,
  };
}
