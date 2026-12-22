export type AttachmentFailure = 'window_not_found' | 'empty' | 'too_large' | 'agent_outdated' | 'unsafe_folder';

/**
 * Why an attachment folder was refused (`unsafe_folder`): a link or junction, something that is not a directory, a folder that is gone right
 * after it was made, a folder open to group or others (what a drive mounted into WSL, such as `/mnt/c`, always looks like), or one whose real
 * path lies outside the attachments folder.
 */
export type UnsafeFolderProblem = 'link' | 'not_directory' | 'missing' | 'open_permissions' | 'outside';

/** A refusal with a reason the caller can act on. `detail` (only `unsafe_folder`) says in words which folder was refused and why; `problem` is the same as a code. */
export class AttachmentError extends Error {
  constructor(readonly reason: AttachmentFailure, readonly detail?: string, readonly problem?: UnsafeFolderProblem) {
    super(detail === undefined ? reason : `${reason}: ${detail}`);
    this.name = 'AttachmentError';
  }
}
