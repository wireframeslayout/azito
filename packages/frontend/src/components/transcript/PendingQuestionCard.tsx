import { useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { OptionList } from './OptionList';
import type { PendingQuestionItem } from './transcriptTypes';

/** 選択肢を押せる質問（回答できる形の 1 問）。それ以外の質問は表示専用。 */
export interface PendingQuestionChoice {
  /** 押された選択肢の位置（0 始まり）。送信済みならその選択肢が選択済みの見た目になる。 */
  selectedIndex: number | null;
  /** 送信中・送信後・失敗後は操作を止める。 */
  disabled: boolean;
  onSelect: (optionIndex: number) => void;
}

interface PendingQuestionCardProps {
  /** 1〜4 問。問ごとに見出し・質問文・選択肢のまとまりを描く。 */
  questions: PendingQuestionItem[];
  /** 最初の質問の選択肢を押せるようにする。省略時はすべて表示専用。 */
  choice?: PendingQuestionChoice;
  /** カード下部の状態表示・導線（送信中、エラー、端末へ移るボタンなど）。 */
  footer?: ReactNode;
}

function QuestionBlock({ question, index, total, choice }: {
  question: PendingQuestionItem;
  index: number;
  total: number;
  choice?: PendingQuestionChoice;
}) {
  const { t } = useTranslation('transcript');
  const questionId = useId();
  const options = question.options.map((option, optionIndex) => ({
    // value = 選択肢の並び順（送出する数字キー = value）。
    value: String(optionIndex + 1),
    label: option.label,
    description: option.description,
  }));
  const selected = choice !== undefined && choice.selectedIndex !== null ? new Set([String(choice.selectedIndex + 1)]) : new Set<string>();

  return (
    <section aria-labelledby={questionId} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-2)' }}>
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 'var(--space-1)',
            padding: '2px var(--space-2)',
            borderRadius: 'var(--radius-sm)',
            background: 'var(--accent-a15)',
            color: 'var(--accent)',
            fontSize: 'var(--font-2xs)',
            fontWeight: 600,
            textTransform: 'uppercase',
            letterSpacing: '0.04em',
            overflowWrap: 'anywhere',
          }}
        >
          <span aria-hidden="true">?</span>
          {question.header ?? t('conversation.question')}
        </span>
        {total > 1 && (
          <span style={{ fontSize: 'var(--font-xs)', color: 'var(--text-dim)' }}>
            {t('conversation.pendingQuestion.questionOf', { index: index + 1, total })}
          </span>
        )}
        <span style={{ fontSize: 'var(--font-xs)', color: 'var(--text-dim)' }}>
          {question.multiSelect ? t('conversation.pendingQuestion.selectMany') : t('conversation.pendingQuestion.selectOne')}
        </span>
      </div>

      <div
        id={questionId}
        style={{ fontSize: 'var(--font-base)', lineHeight: 1.5, color: 'var(--text)', fontWeight: 600, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}
      >
        {question.question}
      </div>

      <OptionList
        options={options}
        kind={question.multiSelect ? 'checkbox' : 'radio'}
        ariaLabelledBy={questionId}
        selectedValues={selected}
        onSelect={choice === undefined ? undefined : (value) => choice.onSelect(Number(value) - 1)}
        disabled={choice?.disabled ?? false}
        focusable={choice !== undefined && !choice.disabled}
      />
    </section>
  );
}

/**
 * オープン中の質問（AskUserQuestion）をチャットに出す表示部品。1〜4 問を、問ごとの見出し・質問文・選択肢の
 * まとまりとして並べる。単一選択は radio、複数選択は checkbox の意味づけ（OptionList kind）で、`choice` を
 * 渡した 1 問だけが押せて、ほかは表示専用。送信・エラー・端末への導線は `footer` に呼び出し側が置く
 * （この部品は API も状態も持たない）。左の縦線は使わず、面（--bg-card）と見出しチップで区切る。
 * 新しい質問が出たことは、画面外の読み上げ用の status 行で伝える。
 */
export function PendingQuestionCard({ questions, choice, footer }: PendingQuestionCardProps) {
  const { t } = useTranslation('transcript');
  return (
    <div style={{ display: 'flex', justifyContent: 'center', margin: 'var(--space-3) 0' }}>
      <div
        style={{
          maxWidth: '90%',
          width: '100%',
          minWidth: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: 'var(--space-4)',
          padding: 'var(--space-3) var(--space-4)',
          borderRadius: 'var(--radius-md)',
          background: 'var(--bg-card)',
        }}
      >
        <div className="sr-only" role="status" aria-live="polite">
          {t('conversation.pendingQuestion.announce', { count: questions.length })}
        </div>
        {questions.map((question, index) => (
          <QuestionBlock
            // 同じ質問の間は並びが変わらない（差し替わるとカードごと作り直される）ので、位置が鍵でよい。
            key={index}
            question={question}
            index={index}
            total={questions.length}
            choice={index === 0 ? choice : undefined}
          />
        ))}
        {footer}
      </div>
    </div>
  );
}
