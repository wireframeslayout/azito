export type MisaoServiceErrorCode =
  | 'usage'
  | 'busy'
  /** The misao folder's lock is held by another user's process (or one that cannot be identified): a possible pre-emption, not "try later". */
  | 'lock_foreign'
  | 'not_managed'
  | 'custom_socket'
  /** The registered systemd unit / launchd agent is another install's (or cannot be told to be this one's): it is left alone. */
  | 'other_install'
  /** launchd has the misao job loaded into both gui/<uid> and user/<uid>: which copy is meant is not guessed. */
  | 'duplicate_load'
  | 'not_installed'
  | 'daemon_not_ready'
  /** Windows does not let the (unsigned) `misao.exe` run. */
  | 'app_control_blocked'
  | 'update_failed'
  /** An agent server's host cannot take misao (not Linux x86_64, no node-pty, an agent too old to report its host). */
  | 'unsupported_host'
  /** Putting misao on an agent server failed part-way (upload, checksum, preparing the release). */
  | 'transfer_failed';

/** A refusal the caller can show as is: the service operation did not (fully) happen, and why. */
export class MisaoServiceError extends Error {
  constructor(readonly code: MisaoServiceErrorCode, message: string) {
    super(message);
    this.name = 'MisaoServiceError';
  }
}
