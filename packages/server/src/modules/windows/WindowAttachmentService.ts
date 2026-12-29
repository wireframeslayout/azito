import type { FastifyBaseLogger } from 'fastify';
import { AgentFileOpOutdatedError } from '../servers/transport/agentFileOpsProtocol';
import { AgentHostOutdatedError } from '../servers/transport/agentHostProtocol';
import type { IServerRepository, ServerConfig } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { IFileOps } from '../../shared/fs/fileOps';
import { pathApiFor } from '../../shared/os/hostPath';
import type { IWindowRepository } from './Window';
import { AttachmentError } from './AttachmentError';
import { prepareAttachmentDir } from './windowAttachmentFolder';
import {
  attachmentDisplayName, attachmentRoot, buildAttachmentPath, isStoredAttachmentName, sessionAttachmentDir, windowAttachmentDir,
} from './windowAttachmentPath';
import type { HostPlatform } from '../../shared/os/hostEnv';

/** One attachment's size limit (the agent's `/api/fileops` accepts far more, so the limit is ours alone). */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
/** Attachments older than this are removed from the window's attachment folder on the next upload. */
export const ATTACHMENT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export interface StoredAttachment {
  /** Absolute path on the window's host. */
  path: string;
  name: string;
  size: number;
}

/** Where an upload goes: the server it lives on, and the folder of the conversation it is for. */
export interface AttachmentTarget {
  server: ServerConfig;
  folderFor: (platform: HostPlatform, root: string) => string;
}

/** What is read of a headless conversation (modules/sessions). */
export interface AttachmentSessions {
  find(id: number): { serverName: string; archivedAt: string | null } | null;
}

/**
 * Puts a file a person attached in a chat on the host of its window (or headless conversation), in the host user's own
 * `~/.azito/attachments/<folder of that conversation>/`
 * (owner-only, outside every working directory so git never sees it), and returns the path the agent can read. No storage settings are involved.
 */
export class WindowAttachmentService {
  constructor(
    private readonly windowRepo: IWindowRepository,
    private readonly serverRepo: IServerRepository,
    private readonly transportFactory: TransportFactory,
    private readonly sessions: AttachmentSessions,
  ) {}

  /** Looks the window up, so a request for a window that is not there is refused before its body is read. */
  resolveTarget(windowId: number): AttachmentTarget {
    const window = this.windowRepo.findById(windowId);
    const server = window ? this.serverRepo.findByName(window.serverName) : null;
    if (!window || !server) throw new AttachmentError('window_not_found');
    return { server, folderFor: (platform, root) => windowAttachmentDir(platform, root, windowId) };
  }

  /** The same for a headless conversation. An archived one takes nothing more. */
  resolveSessionTarget(sessionId: number): AttachmentTarget {
    const session = this.sessions.find(sessionId);
    const server = session && session.archivedAt === null ? this.serverRepo.findByName(session.serverName) : null;
    if (!server) throw new AttachmentError('session_not_found');
    return { server, folderFor: (platform, root) => sessionAttachmentDir(platform, root, sessionId) };
  }

  async store(target: AttachmentTarget, filename: string, data: Buffer, log: Pick<FastifyBaseLogger, 'warn'>): Promise<StoredAttachment> {
    if (data.length === 0) throw new AttachmentError('empty');
    if (data.length > MAX_ATTACHMENT_BYTES) throw new AttachmentError('too_large');

    const home = await this.hostHome(target.server);
    const files = this.transportFactory.getFileOps(target.server);
    const dir = await this.mapOutdatedAgent(() => prepareAttachmentDir(files, home, target.folderFor));
    const name = attachmentDisplayName(filename, files.platform);
    const path = buildAttachmentPath(files.platform, dir, name, Date.now());

    const written = await files.write(path, data, { ownerOnly: true });
    await this.removeExpired(files, dir, written.mtimeMs, log);
    // Answered as it is named under the home, not where it really is (`~/.azito` may be a link): a chat tells an attachment by
    // that form. The real path was for checking and writing.
    const api = pathApiFor(files.platform);
    const named = target.folderFor(files.platform, attachmentRoot(files.platform, home));
    return { path: api.join(named, api.basename(path)), name, size: data.length };
  }

  /** An agent that has `/api/fileops` but not the owner-only create is older than this hub: say so, and make no folder that others could use. */
  private async mapOutdatedAgent<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      if (err instanceof AgentFileOpOutdatedError) throw new AttachmentError('agent_outdated');
      throw err;
    }
  }

  private async hostHome(server: ServerConfig): Promise<string> {
    try {
      return await this.transportFactory.hostHomeDir(server);
    } catch (err) {
      if (err instanceof AgentHostOutdatedError) throw new AttachmentError('agent_outdated');
      throw err;
    }
  }

  /**
   * Removes the attachments of this folder (files named the way a stored attachment is, nothing else) that are older than the retention,
   * measured against the file just written: both times are the host's own clock, so a host whose clock is off does not lose a fresh file.
   * A failure here never fails the upload: the file is already in place.
   */
  private async removeExpired(files: IFileOps, dir: string, writtenAtMs: number, log: Pick<FastifyBaseLogger, 'warn'>): Promise<void> {
    const api = pathApiFor(files.platform);
    const limit = writtenAtMs - ATTACHMENT_RETENTION_MS;
    try {
      const entries = await files.list(dir);
      for (const entry of entries) {
        if (entry.kind !== 'file' || !isStoredAttachmentName(entry.name) || entry.mtimeMs === undefined || entry.mtimeMs >= limit) continue;
        try {
          await files.unlink(api.join(dir, entry.name));
        } catch (err) {
          log.warn({ err, dir, name: entry.name }, 'failed to remove an expired attachment');
        }
      }
    } catch (err) {
      log.warn({ err, dir }, 'failed to clean up the attachment folder');
    }
  }
}
