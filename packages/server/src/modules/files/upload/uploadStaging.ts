import { randomBytes } from 'crypto';
import { FileOpsError, type IFileOps } from '../../../shared/fs/fileOps';
import { pathApiFor } from '../../../shared/os/hostPath';
import { AgentUnreachableError } from '../../servers/transport/AgentUnreachableError';
import type { SqliteUploadStagingRepository } from './SqliteUploadStagingRepository';

/** A staged file that nothing has written to for this long belongs to an upload that is gone (the hub or the link went down). */
export const STALE_STAGING_MS = 60 * 60 * 1000;

export interface UploadLog { warn: (details: object, message: string) => void }

/**
 * The staging files of one server. Each is recorded before it is made and forgotten once it is gone, and only a recorded one
 * is ever removed as a leftover: a name alone proves nothing about whose file it is.
 */
export class UploadStaging {
  /** Files an upload of this process is working on: a sweep running beside it must not take one not made yet for a gone one. */
  private static readonly inUse = new Set<string>();

  constructor(
    readonly ops: IFileOps,
    private readonly serverName: string,
    private readonly records: SqliteUploadStagingRepository,
    private readonly log: UploadLog,
  ) {}

  /** Makes an empty staging file in `folder`; this is also where a host that cannot take an upload says so. */
  async create(folder: string, options: { ownerOnly: boolean }): Promise<string> {
    const staging = pathApiFor(this.ops.platform).join(folder, `.azito-upload-${randomBytes(8).toString('hex')}.part`);
    this.records.add(this.serverName, staging);
    UploadStaging.inUse.add(this.useKey(staging));
    try {
      await this.ops.writeUploadChunk(staging, 0, Buffer.alloc(0), options);
    } catch (err) {
      // Without an answer the file may be there: its record stays for the next sweep.
      if (!(err instanceof AgentUnreachableError)) this.forget(staging);
      UploadStaging.inUse.delete(this.useKey(staging));
      throw err;
    }
    return staging;
  }

  /** The file is no longer this feature's to remove: it was put in place, or it has to be kept for the user. */
  forget(staging: string): void {
    UploadStaging.inUse.delete(this.useKey(staging));
    this.records.remove(this.serverName, staging);
  }

  /** Removes a staged file. A failure is logged and left to the next sweep: it must not replace the reason the upload ended. */
  async discard(staging: string): Promise<void> {
    UploadStaging.inUse.delete(this.useKey(staging));
    try {
      await this.ops.unlink(staging);
    } catch (err) {
      if (!(err instanceof FileOpsError && err.code === 'NOT_FOUND')) {
        this.log.warn({ err, staging }, 'could not remove an upload staging file');
        return;
      }
    }
    this.forget(staging);
  }

  private useKey(staging: string): string {
    return `${this.serverName}\0${staging}`;
  }

  /** Removes the leftovers of uploads that never finished. */
  async sweep(): Promise<void> {
    for (const staging of this.records.list(this.serverName)) {
      if (UploadStaging.inUse.has(this.useKey(staging))) continue;
      try {
        const stat = await this.ops.stat(staging, { followLinks: false, withAge: true });
        if (stat === null) this.forget(staging);
        else if (stat.kind === 'file' && stat.ageMs !== undefined && stat.ageMs > STALE_STAGING_MS) await this.discard(staging);
      } catch (err) {
        this.log.warn({ err, staging }, 'could not look at an upload staging file');
        if (err instanceof AgentUnreachableError) return;
      }
    }
  }
}
