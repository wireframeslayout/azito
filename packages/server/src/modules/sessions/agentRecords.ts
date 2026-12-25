import fs from 'fs';
import path from 'path';

/**
 * The agent servers this hub (by its ID) has started a conversation on, kept beside the database: the conversation's own
 * record goes with its project, and its runner does not. Only such a server has to be reached before it is said that
 * nothing runs there.
 */
export interface AgentRecords {
  has(serverName: string): boolean;
  note(serverName: string): void;
  forget(serverName: string): void;
}

export function agentRecords(dataDir: string, hubId: string): AgentRecords {
  const file = path.join(dataDir, 'agent-conversations.json');
  const read = (): string[] => {
    if (!fs.existsSync(file)) return [];
    const stored = JSON.parse(fs.readFileSync(file, 'utf8')) as { hubId: string; servers: string[] };
    return stored.hubId === hubId ? stored.servers : [];
  };
  const write = (servers: string[]): void => fs.writeFileSync(file, JSON.stringify({ hubId, servers }), { mode: 0o600 });
  return {
    has: (name) => read().includes(name),
    note: (name) => {
      const servers = read();
      if (!servers.includes(name)) write([...servers, name]);
    },
    forget: (name) => {
      const servers = read();
      if (servers.includes(name)) write(servers.filter((s) => s !== name));
    },
  };
}
