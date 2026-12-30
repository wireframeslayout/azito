import { useTranslation } from 'react-i18next';
import { FormTextarea } from '../../ui';

/** Words written for a question that reads otherwise now: not sent, and there to be copied. */
export default function KeptText({ text }: { text: string | undefined }) {
  const { t } = useTranslation('workspace');
  if (!text?.trim()) return null;
  return (
    <label className="action-section">
      <span className="action-meta-line">{t('actions.detail.earlier')}</span>
      <FormTextarea rows={2} readOnly value={text} />
    </label>
  );
}
