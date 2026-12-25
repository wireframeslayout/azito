import { useTranslation } from 'react-i18next';
import type { Proposal } from './wikiTypes';

/** What the screen sends for a person's own edit. */
export const MANUAL_EDIT = { by: 'operator', source: 'manual edit', external: false } as const;

/** Who proposed, from what, in which conversation. */
export function useProvenanceText(): (from: Proposal['provenance']) => string {
  const { t } = useTranslation('wiki');
  return (from) => {
    if (from.by === MANUAL_EDIT.by && from.source === MANUAL_EDIT.source) return t('manualEdit');
    return [
      from.by,
      from.source,
      ...(from.sourceVersion ? [t('sourceVersion', { version: from.sourceVersion })] : []),
      ...(from.sessionId ? [t('conversation', { id: from.sessionId })] : []),
    ].join(' ・ ');
  };
}

/** The order in which the hub looks through the provenance: a finding's line number is the place in this list. */
export const PROVENANCE_FIELDS = ['by', 'source', 'sourceVersion', 'sessionId'] as const;
