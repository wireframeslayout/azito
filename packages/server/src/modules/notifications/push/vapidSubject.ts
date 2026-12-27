/** No address of the operator is known: a push service only uses it to report trouble. */
const DEFAULT_SUBJECT = 'mailto:admin@example.com';

/**
 * The contact a push request is signed with, as `AZITO_VAPID_SUBJECT` gives it. An address without `mailto:` is taken too. Apple
 * refuses every notification whose contact is not a well-formed `mailto:` or `https:` URL (403 `BadJwtToken`); others let it pass.
 */
export function resolveVapidSubject(configured: string | undefined): string {
  const value = configured?.trim();
  if (!value) return DEFAULT_SUBJECT;
  return /^(mailto|https):/i.test(value) ? value : `mailto:${value}`;
}
