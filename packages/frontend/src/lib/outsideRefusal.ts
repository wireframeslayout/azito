/** The hub refused a change or a search because it is outside the project's working folder. */
export const OUTSIDE_REFUSAL_EVENT = 'azito:outside-refusal';

export interface OutsideRefusal {
  serverName: string;
  path: string;
  /** What the hub answered. */
  reason: string;
}

/** The hub has no code for it: this is the phrase its containment check answers with. */
const OUTSIDE = /escapes the allowed directory/;

/** Tells whoever shows the place of a refusal of this kind; any other message is left alone. */
export function reportOutsideRefusal(serverName: string, path: string, reason: string | undefined): void {
  if (!reason || !OUTSIDE.test(reason)) return;
  window.dispatchEvent(new CustomEvent<OutsideRefusal>(OUTSIDE_REFUSAL_EVENT, { detail: { serverName, path, reason } }));
}
