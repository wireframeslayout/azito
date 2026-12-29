import { useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { closeHubVersionDialog, getHubVersionState, subscribeHubVersion } from '../../api/hubVersion';
import Modal from '../Modal';
import { Button, Notice, ToolbarButton } from '../ui';

const reload = () => window.location.reload();

/**
 * Says that the hub is no longer the version this screen is of. Rolled back: a dialog, which can be closed to copy out what
 * was being written, then a band. Newer: a band that can be closed. The app stays mounted, so unsaved edits and the
 * question before leaving remain.
 */
export function HubVersionNotice() {
  const { t } = useTranslation('common');
  const { change, dialogOpen, updating } = useSyncExternalStore(subscribeHubVersion, getHubVersionState);
  const [newerClosed, setNewerClosed] = useState(false);
  if (updating || change === 'none' || (change === 'newer' && newerClosed)) return null;
  const rolledBack = change === 'rolled_back';

  return (
    <>
      <Notice tone={rolledBack ? 'warning' : 'info'} style={{ margin: 8, padding: '6px 10px', flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ minWidth: 0 }}>{t(rolledBack ? 'hubVersion.rolledBack' : 'hubVersion.newer')}</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Button size="sm" variant="primary" onClick={reload}>{t('hubVersion.reload')}</Button>
            {!rolledBack && <ToolbarButton icon="close" label={t('actions.close')} onClick={() => setNewerClosed(true)} />}
          </div>
        </div>
      </Notice>
      {rolledBack && dialogOpen && (
        <Modal
          open
          title={t('hubVersion.title')}
          onClose={closeHubVersionDialog}
          hideCancel
          maxWidth={440}
          actions={(
            <>
              {/* First, so the focus lands here: a key typed as this appears must not load the page again. */}
              <Button onClick={closeHubVersionDialog}>{t('actions.close')}</Button>
              <Button variant="primary" onClick={reload}>{t('hubVersion.reload')}</Button>
            </>
          )}
        >
          <p role="alert" style={{ margin: 0, fontSize: 'var(--font-md)', lineHeight: 1.6 }}>{t('hubVersion.reloadPlease')}</p>
          <p style={{ margin: 'var(--space-2) 0 0', fontSize: 'var(--font-sm)', color: 'var(--text-dim)', lineHeight: 1.6 }}>{t('hubVersion.unsaved')}</p>
        </Modal>
      )}
    </>
  );
}
