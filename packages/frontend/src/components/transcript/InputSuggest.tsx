import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui';
import { OptionList, type OptionListItem } from './OptionList';
import type { InputSuggestView } from './useInputSuggest';

const NO_SELECTED = new Set<string>();

export function inputSuggestPopoverId(idPrefix: string): string {
  return `${idPrefix}-popover`;
}

export function inputSuggestListId(idPrefix: string): string {
  return `${idPrefix}-list`;
}

export function inputSuggestOptionId(idPrefix: string, index: number): string {
  return `${idPrefix}-option-${index}`;
}

interface InputSuggestProps {
  idPrefix: string;
  view: InputSuggestView;
}

/** One suggestion popover for `/`, `$` and `@`: candidate kinds, options, loading, unavailable and file search. */
export default function InputSuggest({ idPrefix, view }: InputSuggestProps) {
  if (!view.open) return null;
  return <InputSuggestPopover idPrefix={idPrefix} view={view} />;
}

function InputSuggestPopover({ idPrefix, view }: { idPrefix: string; view: InputSuggestView }) {
  const { t } = useTranslation('transcript');
  const ref = useRef<HTMLDivElement>(null);
  const onDismissRef = useRef(view.onDismiss);
  onDismissRef.current = view.onDismiss;
  useEffect(() => {
    const handlePointer = (event: MouseEvent | TouchEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onDismissRef.current();
    };
    document.addEventListener('mousedown', handlePointer);
    document.addEventListener('touchstart', handlePointer);
    return () => {
      document.removeEventListener('mousedown', handlePointer);
      document.removeEventListener('touchstart', handlePointer);
    };
  }, []);
  const items: OptionListItem[] = view.rows.map((row, index) => ({
    value: row.value,
    id: inputSuggestOptionId(idPrefix, index),
    label: row.label,
    ...(row.description ? { description: row.description } : {}),
    ...(row.hint ? { hint: row.hint } : {}),
    ...(row.match ? { match: row.match } : {}),
    ...(row.section ? { section: t(`promptBar.inputSuggest.kinds.${row.section}`) } : {}),
  }));
  const listLabel = view.stage === 'options'
    ? t('promptBar.inputSuggest.optionsLabel', { name: view.optionTitle ?? '' })
    : t('promptBar.inputSuggest.listLabel');

  return (
    <div
      ref={ref}
      id={inputSuggestPopoverId(idPrefix)}
      className="raised-surface floating-surface input-suggest"
      aria-label={t('promptBar.inputSuggest.ariaLabel')}
      role="region"
    >
      {view.stage === 'options' && view.optionTitle && (
        <div className="input-suggest-title">{view.optionTitle}</div>
      )}
      {view.rows.length > 0 && (
        <OptionList
          id={inputSuggestListId(idPrefix)}
          ariaLabel={listLabel}
          options={items}
          selectedValues={NO_SELECTED}
          activeValue={view.activeValue}
          onSelect={view.onSelect}
        />
      )}
      {view.notice === 'loading' && (
        <div className="input-suggest-notice" role="status">{t('promptBar.inputSuggest.loading')}</div>
      )}
      {view.notice === 'unavailable' && (
        <div className="input-suggest-notice" role="status">
          <span>{t('promptBar.inputSuggest.unavailable')}</span>
          <Button type="button" variant="ghost" size="sm" onClick={view.onRetry}>{t('promptBar.inputSuggest.retry')}</Button>
        </div>
      )}
      {view.fileSearchFailed && (
        <div className="input-suggest-error" role="alert">{t('promptBar.fileSearchFailed')}</div>
      )}
    </div>
  );
}
