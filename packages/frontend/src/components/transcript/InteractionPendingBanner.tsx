import { useTranslation } from 'react-i18next';
import { Icon } from '../ui/Icon';
import type { WindowViewMode } from '../../lib/windowViewMode';
import { OpenTerminalButton } from './OpenTerminalButton';
import type { PendingContentIssue } from './transcriptTypes';

interface InteractionPendingBannerProps {
  /** ターミナル⇄チャットの表示切替（TerminalChatToggle と共有、Issue #69 S8）。省略時は
   * ボタン自体を出さない（デスクトップ等、WindowChatPanel 経由で viewMode 管理されない経路）。 */
  onChangeViewMode?: (mode: WindowViewMode) => void;
  /** 質問の内容を運べなかった理由が分かっているとき、その理由を添える（黙って内容なしに見せない）。 */
  issue?: PendingContentIssue;
}

/**
 * 会話ビュー末尾の「エージェントが入力を待っている」バナー（Phase B リアルタイム未回答検出）。
 * LiveStatusRow と同じ視覚階層（末尾行、カード化しない）に置くが、経過秒のカウントアップは行わない
 * — こちらは「質問内容」ではなく「待機している」という存在シグナルのみを表す（質問内容自体は
 * 回答確定後に TranscriptEntry type: 'interaction' として遅れて到着する、Phase A 実装済み）。
 * 左ボーダーによる強調はこのプロジェクトでは禁止（AI slop として却下済み）のため、アイコンを
 * チップ状の塗り面（--accent-a15 背景）に載せて強調する。
 */
export function InteractionPendingBanner({ onChangeViewMode, issue }: InteractionPendingBannerProps) {
  const { t } = useTranslation('transcript');

  return (
    <div className="raised-surface"
      role="status"
      aria-live="polite"
      style={{
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 'var(--space-3)',
        margin: 'var(--space-2) 0',
        padding: 'var(--space-2) var(--space-3)',
        borderRadius: 'var(--radius-md)',
        background: 'var(--bg-elevated)',
      }}
    >
      <span
        className="raised-surface"
        aria-hidden="true"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 22,
          height: 22,
          flexShrink: 0,
          borderRadius: 'var(--radius-full)',
          background: 'var(--accent-a15)',
          color: 'var(--accent)',
        }}
      >
        <Icon name="question" size={14} />
      </span>
      <span style={{ flex: 1, minWidth: 0, fontSize: 'var(--font-sm)', color: 'var(--text-dim)', overflowWrap: 'anywhere' }}>
        {t('conversation.pendingInteraction.message')}
        {issue !== undefined && (
          <>
            {' '}
            {t(`conversation.pendingInteraction.issue.${issue}`)}
          </>
        )}
      </span>
      {onChangeViewMode && <OpenTerminalButton onOpen={() => onChangeViewMode('terminal')} />}
    </div>
  );
}

export default InteractionPendingBanner;
