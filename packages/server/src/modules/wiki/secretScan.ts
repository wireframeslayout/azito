import { redactSecretText } from '../../shared/redactSecretText';

const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
/** A git commit id, which wiki pages quote and the general guard would take for a token. */
const COMMIT_ID = /\b[0-9a-f]{40}\b/g;

/** True when the text holds what looks like a secret. It errs on the side of refusing. */
export function looksLikeSecret(text: string): boolean {
  const withoutCommits = text.replace(COMMIT_ID, 'commit');
  return PRIVATE_KEY.test(text) || redactSecretText(withoutCommits) !== withoutCommits;
}
