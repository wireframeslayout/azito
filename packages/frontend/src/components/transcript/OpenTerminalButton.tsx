import { useTranslation } from 'react-i18next';
import { Icon } from '../ui/Icon';

interface OpenTerminalButtonProps {
  /** 端末の表示へ切り替える。 */
  onOpen: () => void;
}

/** 「端末を開く」ボタン。チャットで答えられない・確認できない質問から、端末の表示へ移るための導線。 */
export function OpenTerminalButton({ onOpen }: OpenTerminalButtonProps) {
  const { t } = useTranslation('transcript');
  return (
    <button type="button" className="btn btn-primary btn-sm" onClick={onOpen}>
      <Icon name="terminal" size={14} />
      {t('conversation.pendingInteraction.openTerminal')}
    </button>
  );
}
