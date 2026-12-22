import type { FastifyBaseLogger } from 'fastify';
import type { IServerRepository } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { IFileOps } from '../../shared/fs/fileOps';
import { pathApiFor } from '../../shared/os/hostPath';
import type { TaskTempFiles } from '../../shared/os/taskTempFiles';
import type { IWindowRepository } from './Window';
import { attachmentDisplayName, buildAttachmentPath } from './windowAttachmentPath';

/** One attachment's size limit (the agent's `/api/fileops` accepts far more, so the limit is ours alone). */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
/** Files older than this are removed from the window's attachment folder on the next upload. */
export const ATTACHMENT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export interface StoredAttachment {
  /** Absolute path on the window's host. */
  path: string;
  name: string;
  size: number;
}

export type AttachmentFailure = 'window_not_found' | 'empty' | 'too_large';

export class AttachmentError extends Error {
  constructor(readonly reason: AttachmentFailure) {
    super(reason);
    this.name = 'AttachmentError';
  }
}

/**
 * Puts a file a person attached in the chat on the host of the window, in the temp folder's own `azito-attachments/w<window id>/`
 * (outside every working directory, so git never sees it), and returns the path the agent can read. No storage settings are involved.
 */
export class WindowAttachmentService {
  constructor(
    private readonly windowRepo: IWindowRepository,
    private readonly serverRepo: IServerRepository,
    private readonly transportFactory: TransportFactory,
    private readonly taskTempFiles: TaskTempFiles,
    private readonly now: () => number = Date.now,
  ) {}

  async store(windowId: number, filename: string, data: Buffer, log: Pick<FastifyBaseLogger, 'warn'>): Promise<StoredAttachment> {
    const window = this.windowRepo.findById(windowId);
    const server = window ? this.serverRepo.findByName(window.serverName) : null;
    if (!window || !server) throw new AttachmentError('window_not_found');
    if (data.length === 0) throw new AttachmentError('empty');
    if (data.length > MAX_ATTACHMENT_BYTES) throw new AttachmentError('too_large');

    const tempServer = await this.transportFactory.taskTempServer(server);
    const files = this.transportFactory.getFileOps(server);
    const dir = this.taskTempFiles.attachmentDir(tempServer, windowId);
    const name = attachmentDisplayName(filename, files.platform);
    const path = buildAttachmentPath(files.platform, dir, name, this.now());

    await files.create(dir, 'directory', { recursive: true });
    await files.write(path, data, { ownerOnly: true });
    await this.removeExpired(files, dir, log);
    return { path, name, size: data.length };
  }

  /** A failure here never fails the upload: the file is already in place. */
  private async removeExpired(files: IFileOps, dir: string, log: Pick<FastifyBaseLogger, 'warn'>): Promise<void> {
    const api = pathApiFor(files.platform);
    const limit = this.now() - ATTACHMENT_RETENTION_MS;
    try {
      const entries = await files.list(dir);
      for (const entry of entries) {
        if (entry.kind !== 'file' || entry.mtimeMs === undefined || entry.mtimeMs >= limit) continue;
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
