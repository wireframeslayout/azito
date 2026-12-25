import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import ContextMenu, { useContextMenu } from '../ContextMenu';
import { useLongPress, longPressStyle } from '../../hooks/useLongPress';
import { Icon } from '../ui/Icon';
import { Spinner } from '../ui/Spinner';

export type SignalKey = 'Escape' | 'C-c';

interface StopButtonProps {
  /** Interrupts the agent, or sends one of the keys. Resolves to why it could not, or null. */
  onStop: (action: 'interrupt' | 'key', key?: SignalKey) => Promise<string | null>;
  /** True where there is a terminal to send keys to: long press / right click offers them. */
  keys?: boolean;
}

/**
 * ライブ状態行（LiveStatusRow）右端の「停止」ボタン。タップで割り込み、`keys` があれば長押し／右クリックで
 * Esc・Ctrl+C を個別に選べるメニューを開く（意味の違いを短い説明文つきで併記する）。
 */
export function StopButton({ onStop, keys = false }: StopButtonProps) {
  const { t } = useTranslation('transcript');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { menu, showAt, hide } = useContextMenu();
  const bindLongPress = useLongPress();

  const sendSignal = useCallback(async (action: 'interrupt' | 'key', key?: SignalKey) => {
    setSending(true);
    setError(null);
    try {
      setError(await onStop(action, key));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('liveStatus.stopError'));
    } finally {
      setSending(false);
    }
  }, [onStop, t]);

  const openMenuAt = useCallback((x: number, y: number) => {
    if (sending || !keys) return;
    showAt(x, y, [
      { label: t('liveStatus.sendEscape'), title: t('liveStatus.sendEscapeHint'), onClick: () => void sendSignal('key', 'Escape') },
      { label: t('liveStatus.sendCtrlC'), title: t('liveStatus.sendCtrlCHint'), onClick: () => void sendSignal('key', 'C-c') },
    ]);
  }, [sending, keys, showAt, sendSignal, t]);

  return (
    <span style={{ marginLeft: 'auto', display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
      <button
        type="button"
        className="btn btn-danger btn-sm"
        onClick={() => void sendSignal('interrupt')}
        onContextMenu={(e) => { e.preventDefault(); openMenuAt(e.clientX, e.clientY); }}
        {...bindLongPress((x, y) => openMenuAt(x, y))}
        disabled={sending}
        aria-label={t('liveStatus.stop')}
        title={t(keys ? 'liveStatus.stopHint' : 'liveStatus.stop')}
        style={{ ...longPressStyle, opacity: sending ? 0.7 : 1, cursor: sending ? 'default' : 'pointer' }}
      >
        {sending ? <Spinner size={12} color="var(--danger)" /> : <Icon name="stop" size={14} />}
        {t('liveStatus.stop')}
      </button>
      {error && (
        <div role="alert" style={{ fontSize: 'var(--font-2xs)', color: 'var(--danger)', textAlign: 'right' }}>
          {error}
        </div>
      )}
      {menu && <ContextMenu menu={menu} onClose={hide} />}
    </span>
  );
}

export default StopButton;
