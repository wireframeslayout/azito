import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isLoopbackHost, pairingLink } from '../../../lib/pairingLink';
import type { ClientScope } from '../../../types/client';
import Modal from '../../Modal';
import { Button, CopyableCommand, Notice, SegmentedToggle } from '../../ui';
import { usePairingCode, type ShownCode } from './usePairingCode';

function PairingCodeView({ shown, secondsLeft }: { shown: ShownCode; secondsLeft: number }) {
  const { t } = useTranslation('settings');
  const codeRef = useRef<HTMLParagraphElement>(null);
  // The button that asked for the code is gone by now: focus goes to the code, which also has it read out.
  useEffect(() => { codeRef.current?.focus(); }, [shown.id]);
  if (shown.status === 'used') return <Notice tone="success">{t('devices.pairing.used')}</Notice>;
  if (shown.status !== 'pending' || secondsLeft === 0) {
    const reason = shown.status === 'pending' ? 'expired' : shown.status;
    return <Notice tone="warning">{t(`devices.pairing.${reason}`)}</Notice>;
  }
  const time = `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')}`;
  return (
    <div>
      <p className="device-meta">{t('devices.pairing.enter')}</p>
      <p ref={codeRef} tabIndex={-1} className="pairing-code">
        <span aria-hidden="true">{shown.code}</span>
        {/* Spelled out, one character at a time. */}
        <span className="sr-only">{t('devices.pairing.codeLabel', { code: shown.code.split('').join(' ') })}</span>
      </p>
      {/* A timer is not read out on every tick. */}
      <p className="device-meta" role="timer" aria-live="off">{t('devices.pairing.timeLeft', { time })}</p>
      <p className="device-meta pairing-link-label">{t('devices.pairing.orOpen')}</p>
      <CopyableCommand command={pairingLink(window.location.origin, shown.code)} />
      {isLoopbackHost(window.location.hostname) && (
        <Notice tone="warning" style={{ marginTop: 'var(--space-2)' }}>{t('devices.pairing.loopback')}</Notice>
      )}
    </div>
  );
}

export default function AddDeviceDialog({ onClose, onRegistered }: { onClose: () => void; onRegistered: () => void }) {
  const { t } = useTranslation(['settings', 'common']);
  const [scope, setScope] = useState<ClientScope>('operator');
  const { shown, secondsLeft, issuing, failed, issue } = usePairingCode(onRegistered);
  const scopeHintId = useId();
  const live = shown?.status === 'pending' && secondsLeft > 0;

  return (
    <Modal
      title={t('devices.add')}
      open
      onClose={onClose}
      hideCancel
      maxWidth={440}
      actions={(
        <>
          <Button onClick={onClose}>{t('common:actions.close')}</Button>
          {!live && shown?.status !== 'used' && (
            <Button variant="primary" onClick={() => void issue(scope)} loading={issuing}>
              {t(shown ? 'devices.pairing.again' : 'devices.pairing.issue')}
            </Button>
          )}
        </>
      )}
    >
      {!live && shown?.status !== 'used' && (
        <div className="pairing-scope" role="group" aria-label={t('devices.scope')} aria-describedby={scopeHintId}>
          <SegmentedToggle
            ariaLabel={t('devices.scope')}
            value={scope}
            onChange={setScope}
            options={[
              { value: 'operator', label: t('devices.scopes.operator.label') },
              { value: 'read', label: t('devices.scopes.read.label') },
            ]}
          />
          <p id={scopeHintId} className="device-meta">{t(`devices.scopes.${scope}.description`)}</p>
        </div>
      )}
      {failed && <Notice tone="danger" role="alert">{t('devices.pairing.failed')}</Notice>}
      {/* Present before its content, so that what happens to the code is announced. */}
      <div aria-live="polite">{shown && <PairingCodeView shown={shown} secondsLeft={secondsLeft} />}</div>
    </Modal>
  );
}
