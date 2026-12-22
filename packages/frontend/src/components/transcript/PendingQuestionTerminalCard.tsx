import { useTranslation } from 'react-i18next';
import { PendingQuestionCard } from './PendingQuestionCard';
import { OpenTerminalButton } from './OpenTerminalButton';
import type { PendingQuestionItem, TerminalOnlyReason } from './transcriptTypes';

interface PendingQuestionTerminalCardProps {
  questions: PendingQuestionItem[];
  /** チャットから答えられない理由。案内文を選ぶ。分からないときは一般の案内文。 */
  reason?: TerminalOnlyReason;
  /** 端末の表示へ切り替える。省略時（切り替えの無い経路）は導線を出さない。 */
  onOpenTerminal?: () => void;
}

/**
 * チャットから答えられない形（複数の質問・複数選択・プレビューつきなど）の質問。内容は読めるように
 * 全部表示し、答えは端末で行うよう、理由と「端末を開く」ボタンを添える。端末の画面の写しは埋め込まない。
 */
export function PendingQuestionTerminalCard({ questions, reason, onOpenTerminal }: PendingQuestionTerminalCardProps) {
  const { t } = useTranslation('transcript');
  return (
    <PendingQuestionCard
      questions={questions}
      footer={(
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-3)' }}>
          <span style={{ flex: 1, minWidth: 0, fontSize: 'var(--font-sm)', lineHeight: 1.5, color: 'var(--text-dim)', overflowWrap: 'anywhere' }}>
            {t(`conversation.pendingQuestion.terminalOnly.${reason ?? 'generic'}`)}
          </span>
          {onOpenTerminal !== undefined && <OpenTerminalButton onOpen={onOpenTerminal} />}
        </div>
      )}
    />
  );
}
