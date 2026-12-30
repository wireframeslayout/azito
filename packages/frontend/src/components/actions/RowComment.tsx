import { useTranslation } from 'react-i18next';
import { isImeKey } from '../../lib/ime';
import { Button, FormTextarea } from '../ui';
import { COMMENT_MAX } from './draftAnswer';

interface RowCommentProps {
  /** The name of the field: a row's and the detail's may be on screen together. */
  label: string;
  value: string;
  /** Said in the empty field, where it is not the note of a row. */
  placeholder?: string;
  readOnly: boolean;
  /** What becomes of the note, where that has to be told. */
  hint: string | null;
  /** Set when the note was begun on other content: ties it to what is shown now. */
  onRebind?: () => void;
  onChange: (text: string) => void;
  onFocus: () => void;
  /** The user went on to something else. */
  onLeft: () => void;
  /** Escape: back to the row, the text stays. */
  onLeave: () => void;
}

export default function RowComment({ label, value, placeholder, readOnly, hint, onRebind, onChange, onFocus, onLeft, onLeave }: RowCommentProps) {
  const { t } = useTranslation('workspace');
  return (
    <div className="action-row-comment">
      <FormTextarea
        rows={2}
        maxLength={COMMENT_MAX}
        value={value}
        readOnly={readOnly}
        aria-label={label}
        placeholder={placeholder ?? t('actions.comment.placeholder')}
        onChange={(event) => onChange(event.target.value)}
        onFocus={onFocus}
        // Still the active element: the window lost the focus, the field was not left.
        onBlur={(event) => { if (document.activeElement !== event.target) onLeft(); }}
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
