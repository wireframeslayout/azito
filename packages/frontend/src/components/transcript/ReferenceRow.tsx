import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { formatWindowId, MAX_REFERENCES } from '@azito/shared';
import type { ConversationDirectory } from '../../hooks/useConversationDirectory';
import { Icon } from '../ui/Icon';

export interface ReferenceRowProps {
  /** The numbers the text names, each once. */
  numbers: number[];
  directory: ConversationDirectory;
  onRemove: (number: number) => void;
  /** A send has no answer yet: the text it took is not to be changed. */
  disabled: boolean;
}

/** Under the input: who the message names, made from the text each time. */
export function ReferenceRow({ numbers, directory, onRemove, disabled }: ReferenceRowProps) {
  const { t } = useTranslation('transcript');
  const missing = directory.loaded ? numbers.filter((number) => directory.find(number) === null) : [];
  useEffect(() => {
    missing.forEach((number) => directory.lookFor(number));
  }, [missing.join()]);
  if (numbers.length === 0) return null;
  return (
    <div className="reference-row">
      <ul className="reference-list" aria-label={t('references.label')}>
        {numbers.map((number) => {
          const entry = directory.find(number);
          const id = formatWindowId(number);
          const notFound = missing.includes(number);
          return (
            <li key={number} className={notFound ? 'reference-chip is-missing' : 'reference-chip'}>
              <span className="reference-number">{id}</span>
              {entry && (
                <>
                  <span className="reference-name">{entry.name}</span>
                  <span className="reference-state">{t(`references.states.${entry.state}`)}</span>
                </>
              )}
              {notFound && <span className="reference-name">{t('references.notFound')}</span>}
              <button type="button" className="reference-remove" disabled={disabled} aria-label={t('references.remove', { number: id, name: entry?.name ?? '' }).trim()} onClick={() => onRemove(number)}>
                <Icon name="close" size={14} />
              </button>
            </li>
          );
        })}
      </ul>
      {numbers.length > MAX_REFERENCES && <div className="reference-limit" role="status">{t('references.overLimit', { max: MAX_REFERENCES })}</div>}
    </div>
  );
}
