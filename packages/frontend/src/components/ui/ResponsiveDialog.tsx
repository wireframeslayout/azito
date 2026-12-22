import { useId } from 'react';
import type { ReactNode, RefObject } from 'react';
import { BottomSheet } from './BottomSheet';
import { Overlay } from './Overlay';

interface ResponsiveDialogProps {
  mobile: boolean;
  title: string;
  onClose: () => void;
  initialFocusRef?: RefObject<HTMLElement | null>;
  maxWidth?: number | string;
  children: ReactNode;
}

/** A small dialog: centred on a wide screen, a bottom sheet on a phone. It is open for as long as it is mounted. */
export function ResponsiveDialog({ mobile, title, onClose, initialFocusRef, maxWidth = 400, children }: ResponsiveDialogProps) {
  const titleId = useId();
  const content = <div className="responsive-dialog">
    <h2 id={titleId} className="responsive-dialog-title">{title}</h2>
    {children}
  </div>;
  return mobile
    ? <BottomSheet open onClose={onClose} ariaLabel={title}>{content}</BottomSheet>
    : <Overlay open onClose={onClose} labelledBy={titleId} initialFocusRef={initialFocusRef} maxWidth={maxWidth}>{content}</Overlay>;
}
