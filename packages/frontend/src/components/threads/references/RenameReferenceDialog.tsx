import type { ThreadReference } from '@azito/contract';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { copyText } from '../../storage/storageFiles';
import { Button, FormInput, ResponsiveDialog } from '../../ui';
import { referenceErrorText, type ReferenceErrorCode } from './referenceErrors';
import { useMounted } from './useMounted';
import type { ThreadReferences } from './useThreadReferences';

interface RenameReferenceDialogProps {
  /** As it was when the dialog was opened: what is being written is not replaced by a later title. */
  reference: ThreadReference;
  /** It has been taken out meanwhile: what was written stays, to be copied. */
  gone: boolean;
  archived: boolean;
  update: ThreadReferences['update'];
  setDirty: (dirty: boolean) => void;
  onClose: () => void;
}

export default function RenameReferenceDialog({ reference, gone, archived, update, setDirty, onClose }: RenameReferenceDialogProps) {
  const { t } = useTranslation(['workspace', 'common']);
  const mobile = useIsMobile();
  const [title, setTitle] = useState(reference.title);
  const [failure, setFailure] = useState<ReferenceErrorCode | null>(null);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const running = useRef(false);
  const mounted = useMounted();
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();

  const changed = title !== reference.title;
  useEffect(() => {
    if (!changed) return;
    setDirty(true);
    return () => setDirty(false);
    // The callback is made anew at every render.
  }, [changed]);

  const removed = gone || failure === 'reference_not_found';
  const blocked: ReferenceErrorCode | null = removed ? 'reference_not_found' : archived ? 'thread_archived' : null;
  const shown = blocked ?? failure;

  const save = async () => {
    if (running.current || blocked) return;
    running.current = true;
    setSaving(true);
    setFailure(null);
    const code = await update(reference.id, { title: title.trim() });
    // Closed meanwhile: a dialog opened since is not this one's to close.
    if (!mounted.current) return;
    running.current = false;
    setSaving(false);
    if (code === null) onClose();
    else setFailure(code);
  };
  const copy = () => { void copyText(title).then(() => setCopied(true), () => setCopied(false)); };

  return (
    <ResponsiveDialog mobile={mobile} title={t('threadReferences.rename')} onClose={onClose} initialFocusRef={inputRef}>
      <form className="reference-add" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <label htmlFor={inputId}>{t('threadReferences.titleLabel')}</label>
        <FormInput id={inputId} ref={inputRef} value={title} maxLength={200} autoComplete="off" readOnly={saving}
          onChange={(event) => { setTitle(event.target.value); setFailure(null); setCopied(false); }}
        />
        <p className="reference-hint">{t('threadReferences.titleHint')}</p>
        <p className="reference-error" aria-live="polite">{shown && referenceErrorText(t, shown)}</p>
        <div className="reference-dialog-actions">
          {shown && <Button type="button" onClick={copy}>{t(copied ? 'common:copyCommand.copied' : 'common:copyCommand.copy')}</Button>}
          <Button type="submit" variant="primary" disabled={blocked !== null} loading={saving}>{t('common:actions.save')}</Button>
        </div>
      </form>
    </ResponsiveDialog>
  );
}
