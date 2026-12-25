import type { WikiQueryService } from '../wiki/WikiQueryService';
import { WikiError } from '../wiki/wikiTypes';
import type { SessionAccess } from './wikiTools';

/** Claude Code shows the first 4,096 characters: the table of contents is cut to fit below that with the text before it. */
export const TOC_MAX_BYTES = 3500;

const PREFACE = [
  'AZITO wiki: the knowledge of this project and of all projects (rules, procedures, facts, cautions).',
  'Look there before you assume how things are done here. When you learn something lasting that it lacks or gets wrong, propose it with wiki_propose.',
].join('\n');

export async function wikiInstructions(queries: WikiQueryService, access: SessionAccess): Promise<string> {
  try {
    return `${PREFACE}\n\n${await queries.toc(access, access.projectId, TOC_MAX_BYTES)}`;
  } catch (err) {
    // No wiki (no git on this machine, a project that is gone): the conversation goes on, and is told why.
    if (!(err instanceof WikiError)) throw err;
    return `${PREFACE}\n\nThe wiki cannot be read now: ${err.message}`;
  }
}
