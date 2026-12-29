import type {
  ReadSessionBeforeResult,
  ReadSessionResult,
  ListSessionsOptions,
  SessionSummary,
  SessionTailState, BackgroundTasks,
  TranscriptReader,
  SubagentSummary,
  TranscriptSource,
} from './TranscriptSource';

/**
 * 会話ログがハブ自身のマシンにある場合の TranscriptSource。同期の TranscriptReader をそのまま
 * 呼び、非同期の口に合わせるだけ（パース・探索のロジックは reader 側にあり、エージェント上の
 * 読み取りと共有する）。
 */
export class LocalTranscriptSource implements TranscriptSource {
  constructor(private readonly reader: TranscriptReader) {}

  get agentType(): string {
    return this.reader.agentType;
  }

  async listSubagents(sessionId: string): Promise<SubagentSummary[] | null> {
    if (!this.reader.listSubagents) throw new Error('Subagents are unsupported');
    return this.reader.listSubagents(sessionId);
  }

  async readSubagent(sessionId: string, agentId: string, offset?: number, before?: number): Promise<ReadSessionResult | ReadSessionBeforeResult | null> {
    if (!this.reader.readSubagent) throw new Error('Subagents are unsupported');
    return this.reader.readSubagent(sessionId, agentId, offset, before);
  }

  async listSessions(limit?: number, options?: ListSessionsOptions): Promise<SessionSummary[]> {
    return this.reader.listSessions(limit, options);
  }

  async readSession(sessionId: string, offset?: number, attachmentFolders?: readonly string[]): Promise<ReadSessionResult | null> {
    return this.reader.readSession(sessionId, offset, undefined, attachmentFolders);
  }

  async readSessionBefore(sessionId: string, before: number, attachmentFolders?: readonly string[]): Promise<ReadSessionBeforeResult | null> {
    return this.reader.readSessionBefore(sessionId, before, undefined, attachmentFolders);
  }

  async readImage(mediaId: string): Promise<Buffer | null> {
    return this.reader.readImage(mediaId);
  }

  async getSessionCwd(sessionId: string): Promise<{ cwd: string | null } | null> {
    return this.reader.getSessionCwd(sessionId);
  }

  async sessionExists(sessionId: string): Promise<boolean> {
    if (!this.reader.sessionExists) throw new Error(`The ${this.reader.agentType} reader cannot tell whether a session exists`);
    return this.reader.sessionExists(sessionId);
  }

  async getSessionMtimeMs(sessionId: string): Promise<number | null> {
    return this.reader.getSessionMtimeMs(sessionId);
  }

  async getSessionCreatedMs(sessionId: string): Promise<number | null> {
    return this.reader.getSessionCreatedMs(sessionId);
  }

  async runningBackground(sessionId: string, since: number): Promise<BackgroundTasks | null> {
    if (!this.reader.runningBackground) throw new Error(`${this.reader.agentType} records do not tell what runs in the background`);
    return this.reader.runningBackground(sessionId, since);
  }

  getSessionTailState(sessionId: string, heldToolUseId?: string): Promise<SessionTailState> {
    return this.reader.getSessionTailState(sessionId, heldToolUseId);
  }
}
