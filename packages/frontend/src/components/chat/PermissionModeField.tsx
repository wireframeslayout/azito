import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { SegmentedToggle } from '../ui';
import type { PermissionMode } from './sessionTypes';

/** Whether the agent asks before changes and commands. The default is that it does not, which is always spelled out. */
export default function PermissionModeField({ value, onChange, readOnly }: { value: PermissionMode; onChange: (value: PermissionMode) => void; readOnly?: boolean }) {
  const { t } = useTranslation('chat');
  const hintId = useId();
  return (
    <div role="group" aria-label={t('permission.label')} aria-describedby={hintId} aria-disabled={readOnly || undefined} className="chat-field">
      <span className="chat-field-label">{t('permission.label')}</span>
      <SegmentedToggle
        ariaLabel={t('permission.label')}
        value={value}
        onChange={onChange}
        options={[
          { value: 'bypassPermissions', label: t('permission.bypassPermissions') },
          { value: 'default', label: t('permission.default') },
        ]}
      />
      <p id={hintId} className="chat-hint">{t(`permission.hint.${value}`)}</p>
    </div>
  );
}
