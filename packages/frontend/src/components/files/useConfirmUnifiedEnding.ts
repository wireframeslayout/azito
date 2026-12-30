import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useConfirm } from '../../hooks/useConfirm';
import { LINE_ENDING_NAMES, restoreLineEndings } from '../../utils/lineEndings';

/**
 * Runs `write`, after asking where saving `edited` over `base` would give every line the same ending: a mixed file that
 * was rewritten too much to keep each line's own.
 */
export function useConfirmUnifiedEnding(): (base: string, edited: string, write: () => void) => void {
  const { t } = useTranslation('files');
  const confirm = useConfirm();
  /** One press of Ctrl+S reaches both the editor's key map and the viewer: it is asked once. */
  const asking = useRef(false);
  return (base, edited, write) => {
    const { unified } = restoreLineEndings(base, edited);
    if (!unified) { write(); return; }
    if (asking.current) return;
    asking.current = true;
    const ending = LINE_ENDING_NAMES[unified];
    void confirm({ title: t('editor.unifyEndings.title', { ending }), message: t('editor.unifyEndings.message', { ending }), confirmLabel: t('editor.unifyEndings.confirm') })
      .then((yes) => {
        asking.current = false;
        if (yes) write();
      });
  };
}
