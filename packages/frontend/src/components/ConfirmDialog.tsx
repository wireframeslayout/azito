import { useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ModalContent } from './Modal';
import { Button, Overlay } from './ui';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  onConfirm: () => void;
  onCancel: () => void;
  loading?: boolean;
  confirmLabel?: string;
  confirmVariant?: 'danger' | 'primary';
  /** A second, destructive action; the confirm button then takes the focus, so that it is the one Enter gives. */
  alternative?: { label: string; onClick: () => void };
}

export default function ConfirmDialog({
  open, title, message, onConfirm, onCancel,
  loading = false,
  confirmLabel,
  confirmVariant = 'danger',
  alternative,
}: ConfirmDialogProps) {
  const { t } = useTranslation('common');
  const titleId = useId();
  const confirmRef = useRef<HTMLButtonElement>(null);
  return (
    <Overlay
      labelledBy={titleId}
      variant="alert"
      dismissOnBackdrop={false}
      initialFocusRef={alternative ? confirmRef : undefined}
      busy={loading}
      open={open}
      onClose={onCancel}
      maxWidth={400}
    >
      <ModalContent titleId={titleId} title={title} onClose={onCancel} closeDisabled={loading} actions={
        <>
          {alternative && <Button variant="danger" onClick={alternative.onClick} disabled={loading}>{alternative.label}</Button>}
          <Button
            ref={confirmRef}
            variant={confirmVariant}
            onClick={onConfirm}
            loading={loading}
          >
            {confirmLabel ?? t('actions.confirm')}
          </Button>
        </>
      }>
      <p style={{ fontSize: 'var(--font-md)', color: 'var(--text-dim)', lineHeight: 1.5, margin: 0, whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>
        {message}
      </p>
      </ModalContent>
    </Overlay>
  );
}
