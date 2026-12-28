import { DEFAULT_MAX_CHATS, type IServerRepository } from './Server';

/** The limit recorded for a server; a server with no row (removed while its conversation still runs on) gets the default. */
export function maxChatsOfServer(serverRepo: Pick<IServerRepository, 'findByName'>, serverName: string): number | null {
  const server = serverRepo.findByName(serverName);
  return server ? server.maxChats : DEFAULT_MAX_CHATS;
}
