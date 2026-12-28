import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { formatWindowId } from '@azito/shared';
import type { ConversationDirectory } from '../../hooks/useConversationDirectory';
import './transcript.css';

/** A `@W-41` of a sent message: what it names, under the name it has now. */
export function ReferenceToken({ number, directory }: { number: number; directory: ConversationDirectory }) {
  const { t } = useTranslation('transcript');
  const entry = directory.find(number);
  const id = formatWindowId(number);
  const missing = entry === null && directory.loaded;
  useEffect(() => directory.readTitles(), []);
  useEffect(() => {
    if (missing) directory.lookFor(number);
  }, [missing, number]);
  if (entry) {
    return (
      <button type="button" className="reference-token" title={t('references.open', { number: id, name: entry.name })} onClick={() => directory.open(entry)}>
        <span className="reference-number">@{id}</span>
        <span className="reference-name">{entry.name}</span>
      </button>
    );
  }
  if (!missing) return <>@{id}</>;
  return (
    <span className="reference-token is-missing">
      <span className="reference-number">@{id}</span>
      <span className="reference-name">{t('references.notFound')}</span>
    </span>
  );
}
