import type { ServerConfig } from '../../servers/Server';
import type { AgentTransport } from '../../servers/transport/AgentTransport';
import { AgentTranscriptSource, fetchAgentAttachment } from './AgentTranscriptSource';
import { readAttachment } from '../media/attachmentMedia';
import type { ConversationSource, TranscriptSource } from './TranscriptSource';
import { ClaudeTranscriptSource } from './ClaudeTranscriptSource';
import { LocalTranscriptSource } from './LocalTranscriptSource';
import path from 'node:path';

export type TranscriptServer = Pick<ServerConfig, 'name' | 'type' | 'host' | 'agentPort' | 'agentToken' | 'muxRuntime'>;

/**
 * サーバーごとの会話ログの読み取り口を返す。会話ログはエージェントが動くマシンにあるため、
 * 読み取り先はウィンドウのサーバーで決まる。
 */
export interface TranscriptSourceProvider {
  /**
   * そのサーバーの会話ログを読む TranscriptSource 群。会話ログを読めないサーバー種別（ssh）は null。
   * エージェントサーバーのソースはエージェントに届かないとき（読み取り時に）AgentUnreachableError を投げる。
   */
  forServer(server: TranscriptServer, claudeConfigDir?: string | null): TranscriptSource[] | null;

  /**
   * Where one headless conversation is read, by the reader `agent`: unlike `forServer`, a named folder is honoured on an
   * agent server too. Null for a server whose conversations cannot be read.
   */
  forConversation(server: TranscriptServer, agent: string, configDir: string | null): ConversationSource | null;

  /**
   * The bytes of an attachment in one of `folders` on the server's machine; null when there is none that may be read, or
   * the server's files cannot be read.
   */
  readAttachment(server: TranscriptServer, mediaId: string, folders: readonly string[]): Promise<Buffer | null>;
}

/** AgentTransport を引く口（TransportFactory.getAgentTransport）。 */
export interface AgentTransportLookup {
  getAgentTransport(server: TranscriptServer): AgentTransport;
}

/**
 * local はハブ自身の会話ログ、agent はエージェント上の会話ログ（エージェントの API 経由。読む agentType は
 * local と同じ）、ssh は読めない。
 *
 * 隔離（isolationIntent）サーバーでも agent と同じく読む。隔離が守るのは「サーバーがオペレーター相当の
 * 資格情報を持たない」「ハブが注入しない」ことで、会話ログの読み取りはハブ → エージェントの既存のトークンで
 * 会話ログ（エージェントが自分で書いたもの）を受け取るだけ。ハブの秘密は送らず、エージェントに新しい権限も
 * 与えない（docs/{ja,en}/isolated-execution.md）。
 */
export class HostTranscriptSourceProvider implements TranscriptSourceProvider {
  private readonly configuredLocalSources = new Map<string, TranscriptSource[]>();
  private readonly agentSources = new Map<string, { transport: AgentTransport; sources: TranscriptSource[] }>();

  constructor(
    private readonly localSources: TranscriptSource[],
    private readonly transports: AgentTransportLookup,
  ) {}

  forConversation(server: TranscriptServer, agent: string, configDir: string | null): ConversationSource | null {
    if (server.type === 'agent' && configDir) {
      return new AgentTranscriptSource(agent, server.name, this.transports.getAgentTransport(server)).inFolder(configDir);
    }
    return this.forServer(server, configDir)?.find((source) => source.agentType === agent) ?? null;
  }

  async readAttachment(server: TranscriptServer, mediaId: string, folders: readonly string[]): Promise<Buffer | null> {
    if (server.type === 'local') return readAttachment(mediaId, folders);
    if (server.type !== 'agent') return null;
    return fetchAgentAttachment(this.transports.getAgentTransport(server), server.name, mediaId, folders);
  }

  forServer(server: TranscriptServer, claudeConfigDir?: string | null): TranscriptSource[] | null {
    if (server.type === 'local') {
      if (!claudeConfigDir) return this.localSources;
      let sources = this.configuredLocalSources.get(claudeConfigDir);
      if (!sources) {
        const claude = new LocalTranscriptSource(new ClaudeTranscriptSource(path.join(claudeConfigDir, 'projects')));
        sources = this.localSources.map((source) => source.agentType === 'claude' ? claude : source);
        this.configuredLocalSources.set(claudeConfigDir, sources);
      }
      return sources;
    }
    if (server.type !== 'agent') return null;

    // TransportFactory はトークンや mux runtime が変わると AgentTransport を作り直す。別の transport に
    // なったら、古い transport を握ったソースは捨てる。
    const transport = this.transports.getAgentTransport(server);
    const cached = this.agentSources.get(server.name);
    if (cached && cached.transport === transport) return cached.sources;

    const sources = this.localSources.map((local) => new AgentTranscriptSource(local.agentType, server.name, transport));
    this.agentSources.set(server.name, { transport, sources });
    return sources;
  }
}
