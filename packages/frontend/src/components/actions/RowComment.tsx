import { useTranslation } from 'react-i18next';
import { isImeKey } from '../../lib/ime';
import { Button, FormTextarea } from '../ui';
import { COMMENT_MAX } from './draftAnswer';

interface RowCommentProps {
  title: string;
  value: string;
  readOnly: boolean;
  /** It was opened to be written in. */
  autoFocus: boolean;
  /** What becomes of the note, where that has to be told. */
  hint: string | null;
  /** Set when the note was begun on other content: ties it to what is shown now. */
  onRebind?: () => void;
  onChange: (text: string) => void;
  onFocus: () => void;
  /** Escape: back to the row, the text stays. */
  onLeave: () => void;
}

export default function RowComment({ title, value, readOnly, autoFocus, hint, onRebind, onChange, onFocus, onLeave }: RowCommentProps) {
  const { t } = useTranslation('workspace');
  return (
    <div className="action-row-comment">
      <FormTextarea
        rows={2}
        maxLength={COMMENT_MAX}
        value={value}
        readOnly={readOnly}
        autoFocus={autoFocus}
        aria-label={t('actions.comment.label', { title })}
        placeholder={t('actions.comment.placeholder')}
        onChange={(event) => onChange(event.target.value)}
        onFocus={onFocus}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || isImeKey(event.nativeEvent)) return;
          event.preventDefault();
          event.stopPropagation();
          onLeave();
        }}
      />
      {(hint || onRebind) && (
        <div className="action-row-comment-foot">
          {hint && <span>{hint}</span>}
          {onRebind && <Button size="sm" onClick={onRebind}>{t('actions.comment.rebind')}</Button>}
        </div>
      )}
    </div>
  );
}
