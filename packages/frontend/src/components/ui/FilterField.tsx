import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from './Icon';

interface FilterFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
}

/** The "narrow this list" row of a sidebar: a magnifier, the text, and a clear button once something is typed. Escape clears too. */
export function FilterField({ label, value, onChange }: FilterFieldProps) {
  const { t } = useTranslation('common');
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="filter-field">
      <span className="filter-field-icon"><Icon name="search" size={14} /></span>
      <input ref={input} type="text" aria-label={label} placeholder={label} value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Escape' && value && !event.nativeEvent.isComposing) { event.preventDefault(); onChange(''); } }} />
      {value && (
        <button type="button" className="icon-btn filter-field-clear" aria-label={t('actions.clearFilter')} title={t('actions.clearFilter')}
          onClick={() => { onChange(''); input.current?.focus(); }}>
          <Icon name="close" size={14} />
        </button>
      )}
    </div>
  );
}
