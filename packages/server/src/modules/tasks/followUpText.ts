const USER_INSTRUCTIONS_HEADING = '## User Instructions\n';

/** What the person wrote, without the phase texts a follow-up for chosen phases is sent with. */
export function userInstructionsOf(comment: string): string {
  const at = comment.indexOf(USER_INSTRUCTIONS_HEADING);
  return at >= 0 ? comment.slice(at + USER_INSTRUCTIONS_HEADING.length) : comment;
}
