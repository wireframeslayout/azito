import fs from 'fs';
import type { SecretFileGuard } from '../../os/secretFileGuard';

/**
 * Makes an empty file only its owner can read, before SQLite writes into it (SQLite would make it by the umask; its WAL
 * and journal take the mode of the file). A file that is already there is restricted instead.
 */
export function ensurePrivateFile(file: string, guard: SecretFileGuard): void {
  if (fs.existsSync(file)) {
    guard.repairFile(file);
    return;
  }
  // Windows: the guard makes the file with the owner-only ACL. Elsewhere it does nothing, and the mode is given at creation.
  guard.prepareFile(file);
  if (!fs.existsSync(file)) fs.closeSync(fs.openSync(file, 'wx', 0o600));
}
