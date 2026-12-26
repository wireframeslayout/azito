export type AttachmentFailure = 'window_not_found' | 'session_not_found' | 'empty' | 'too_large' | 'agent_outdated' | 'unsafe_folder';

/**
 * Why an attachment folder was refused (`unsafe_folder`): a link or junction, something that is not a directory (a file with the folder's name), a folder
 * that is gone right after it was made, a folder open to group or others (what a drive mounted into WSL, such as `/mnt/c`, always looks like), one whose
 * real path lies outside the attachments folder, or one that could not be made (`permission_denied`, or `cannot_create` for any other reason).
 */
export type UnsafeFolderProblem = 'link' | 'not_directory' | 'missing' | 'open_permissions' | 'outside' | 'permission_denied' | 'cannot_create';

/**
 * A refusal with a reason the caller can act on. `problem` (only `unsafe_folder`) is the same as a code and is all the client is told. `detail` says in
 * words which folder was refused and why, with the host's own paths and messages: it goes to the server's log, never into a response.
 */
export class AttachmentError extends Error {
  constructor(readonly reason: AttachmentFailure, readonly detail?: string, readonly problem?: UnsafeFolderProblem) {
    super(detail === undefined ? reason : `${reason}: ${detail}`);
    this.name = 'AttachmentError';
  }
}
