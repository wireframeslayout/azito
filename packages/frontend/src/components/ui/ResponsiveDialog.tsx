import { useId } from 'react';
import type { ReactNode, RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { BottomSheet } from './BottomSheet';
import { Overlay } from './Overlay';
import { ToolbarButton } from './ToolbarButton';

interface ResponsiveDialogProps {
  mobile: boolean;
  title: string;
  onClose: () => void;
  initialFocusRef?: RefObject<HTMLElement | null>;
  maxWidth?: number | string;
  /** See `Overlay`: used by the centred dialog. */
  fallbackFocusTo?: () => HTMLElement | null;
  children: ReactNode;
}

/** A small dialog: centred on a wide screen, a bottom sheet on a phone. It is open for as long as it is mounted. */
export function ResponsiveDialog({ mobile, title, onClose, initialFocusRef, maxWidth = 400, fallbackFocusTo, children }: ResponsiveDialogProps) {
  const { t } = useTranslation('common');
  const titleId = useId();
  const content = <div className="responsive-dialog floating-surface">
    <div className="responsive-dialog-head">
      <h2 id={titleId} className="responsive-dialog-title">{title}</h2>
      <ToolbarButton icon="close" label={t('actions.close')} onClick={onClose} />
    </div>
    {children}
  </div>;
  return mobile
    ? <BottomSheet open onClose={onClose} label={title} initialFocusRef={initialFocusRef}>{content}</BottomSheet>
    : <Overlay open onClose={onClose} fallbackFocusTo={fallbackFocusTo} labelledBy={titleId} initialFocusRef={initialFocusRef} maxWidth={maxWidth}>{content}</Overlay>;
}
