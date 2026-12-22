import { FileOpsError, type FileOpsErrorCode } from '../../../shared/fs/fileOps';
import { AgentFileOpOutdatedError } from '../../servers/transport/agentFileOpsProtocol';
import { AgentUnreachableError } from '../../servers/transport/AgentUnreachableError';

/** Why an upload did not happen, as the screen is told it. */
export type UploadErrorCode =
  | 'too_large' | 'incomplete' | 'exists' | 'changed' | 'symlink' | 'permission' | 'no_space' | 'agent_outdated' | 'unreachable'
  | 'outside' | 'git' | 'invalid_name' | 'not_directory' | 'not_file' | 'not_found' | 'failed'
  /** The old file could not be put back after a failed overwrite; the message says where the copies are. */
  | 'restore_failed'
  /** The request to put the file in place got no answer: it may or may not have happened. */
  | 'outcome_unknown';

export class UploadError extends Error {
  constructor(readonly status: number, readonly code: UploadErrorCode, message: string) {
    super(message);
    this.name = 'UploadError';
  }
}

const FILE_OPS_ANSWERS: Record<FileOpsErrorCode, [number, UploadErrorCode]> = {
  ALREADY_EXISTS: [409, 'exists'],
  CONFLICT: [409, 'changed'],
  SYMLINK_REFUSED: [400, 'symlink'],
  PERMISSION_DENIED: [403, 'permission'],
  NO_SPACE: [507, 'no_space'],
  UNSUPPORTED: [501, 'agent_outdated'],
  RESTORE_FAILED: [500, 'restore_failed'],
  NOT_A_DIRECTORY: [400, 'not_directory'],
  NOT_A_FILE: [400, 'not_file'],
  NOT_FOUND: [404, 'not_found'],
  INVALID_PATH: [400, 'invalid_name'],
  TOO_LARGE: [413, 'too_large'],
  FAILED: [500, 'failed'],
};

/** The answer for a failure the screen can explain, or null for one that is nobody's to explain here. */
export function toUploadError(err: unknown): UploadError | null {
  if (err instanceof UploadError) return err;
  if (err instanceof AgentFileOpOutdatedError) return new UploadError(501, 'agent_outdated', err.message);
  if (err instanceof AgentUnreachableError) return new UploadError(503, 'unreachable', err.message);
  if (err instanceof FileOpsError) return new UploadError(...FILE_OPS_ANSWERS[err.code], err.message);
  return null;
}
