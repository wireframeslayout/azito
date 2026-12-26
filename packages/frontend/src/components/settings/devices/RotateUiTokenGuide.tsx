import { useTranslation } from 'react-i18next';
import { DocsLink } from '../../ui';

/**
 * Revoking a device does not help while the UI token it may hold still works. That only concerns a hub whose UI token was entered on
 * other devices before, so it is folded under that condition instead of being asked of everyone.
 */
export default function RotateUiTokenGuide() {
  const { t } = useTranslation('settings');
  return (
    <details className="device-rotate">
      <summary>{t('devices.rotate.title')}</summary>
      <p>{t('devices.rotate.why')}</p>
      <ol>
        {(['replace', 'restart', 'signIn', 'review', 'harness'] as const).map((step) => <li key={step}>{t(`devices.rotate.${step}`)}</li>)}
      </ol>
      <DocsLink page="security-setup" label={t('devices.rotate.docs')} />
    </details>
  );
}
