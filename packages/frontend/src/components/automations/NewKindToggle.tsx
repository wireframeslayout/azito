import { useTranslation } from 'react-i18next';
import { SegmentedToggle } from '../ui';
import './automations.css';

/** What "new" makes. */
export default function NewKindToggle({ value, onChange }: { value: 'thread' | 'automation'; onChange: (value: 'thread' | 'automation') => void }) {
  const { t } = useTranslation('automations');
  return (
    <div className="automation-new-kind">
      <SegmentedToggle
        size="md"
        ariaLabel={t('new.label')}
        value={value}
        onChange={onChange}
        options={[{ value: 'thread', label: t('new.thread') }, { value: 'automation', label: t('new.automation') }]}
      />
    </div>
  );
}
