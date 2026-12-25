import { useTranslation } from 'react-i18next';
import { DocsLink, Notice } from '../../ui';

/** Revoking a device does not help while the UI token it may have read still works, so renewing it is suggested once devices exist. */
export default function RotateUiTokenGuide() {
  const { t } = useTranslation('settings');
  return (
    <Notice tone="warning" style={{ marginTop: 'var(--space-4)' }} sub={t('devices.rotate.why')}
      action={<DocsLink page="security-setup" label={t('devices.rotate.docs')} />}>
      {t('devices.rotate.title')}
      <details className="device-rotate">
        <summary>{t('devices.rotate.steps')}</summary>
        <ol>
          {(['replace', 'restart', 'review', 'signIn'] as const).map((step) => <li key={step}>{t(`devices.rotate.${step}`)}</li>)}
        </ol>
      </details>
    </Notice>
  );
}
