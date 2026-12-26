import type { ServerConfig } from './Server';

/** The chat conversations running on an agent server, as the server operations see them (implemented by modules/sessions). */
export interface ServerConversationsPort {
  /** How many have a process there; rejects when that cannot be told. */
  running(server: ServerConfig): Promise<number>;
  /**
   * One line per conversation that still has work (then nothing was changed); otherwise ends the idle ones. A server that
   * cannot be reached is judged by the hub's records, unless `mustReach`: then this rejects.
   */
  release(server: ServerConfig, options?: { mustReach: boolean }): Promise<string[]>;
}

/** The refusal of an operation that would cut conversations off. */
export function runningConversationsRefusal(lines: string[]): { error: string; message: string; conversations: string[] } {
  return {
    error: 'server_has_running_conversations',
    message: `このサーバーで実行中の会話があるため変更できません。会話を止めてから再度実行してください。\n${lines.join('\n')}`,
    conversations: lines,
  };
}
