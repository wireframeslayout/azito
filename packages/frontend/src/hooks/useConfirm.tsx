import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import ConfirmDialog from '../components/ConfirmDialog';

export interface ConfirmOptions {
  title: string;
  message?: string;
  /** The message as it is once this has resolved, in place of `message`: for what is still being read. It does not reject. */
  later?: Promise<string>;
  confirmLabel?: string;
  /** Destructive action (delete/kill/remove/rotate) — renders the confirm button in the danger variant. */
  danger?: boolean;
}

type ConfirmFn = (opts: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<ConfirmFn | null>(null);

/**
 * Promise-based replacement for window.confirm(). Resolves `true` when the user
 * confirms, `false` on cancel (Cancel button, backdrop click, or Escape — see
 * Modal.tsx). Must be called from a component rendered under ConfirmProvider
 * (mounted once in Layout.tsx, so every route has access to it).
 */
export function useConfirm(): ConfirmFn {
  const ctx = useContext(ConfirmContext);
  if (!ctx) throw new Error('useConfirm must be used within ConfirmProvider');
  return ctx;
}

interface PendingConfirm extends ConfirmOptions {
  resolve: (value: boolean) => void;
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation('common');
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const [arrived, setArrived] = useState<{ of: PendingConfirm; message: string } | null>(null);
  /** Asked and not answered, in the order asked; the first is the one on screen. */
  const waiting = useRef<PendingConfirm[]>([]);
  /** A dialog was just answered and has not given the focus back yet. */
  const closing = useRef(false);

  const confirm = useCallback<ConfirmFn>((opts) => (
    new Promise<boolean>((resolve) => {
      waiting.current.push({ ...opts, resolve });
      if (!closing.current && waiting.current.length === 1) setPending(waiting.current[0]);
    })
  ), []);

  const settle = useCallback((value: boolean) => {
    // A second answer before the dialog is gone is not for the next one, which was not seen yet.
    if (waiting.current[0] !== pending) return;
    closing.current = true;
    waiting.current.shift()?.resolve(value);
    setPending(null);
  }, [pending]);

  useEffect(() => {
    if (!pending?.later) return undefined;
    let closed = false;
    // An answer for a dialog that is gone must not take the place of what the one on screen was told.
    void pending.later.then((message) => { if (!closed) setArrived({ of: pending, message }); });
    return () => { closed = true; };
  }, [pending]);

  // The closed dialog gives the focus back after it has gone. The next one opens after that, or the focus would be taken
  // out of it again.
  useEffect(() => {
    if (pending) return undefined;
    const timer = setTimeout(() => {
      closing.current = false;
      if (waiting.current.length > 0) setPending(waiting.current[0]);
    });
    return () => clearTimeout(timer);
  }, [pending]);

  useEffect(() => () => {
    for (const { resolve } of waiting.current.splice(0)) resolve(false);
  }, []);

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <ConfirmDialog
        open={pending !== null}
        title={pending?.title ?? ''}
        message={(arrived && arrived.of === pending ? arrived.message : pending?.message) ?? ''}
        onConfirm={() => settle(true)}
        onCancel={() => settle(false)}
        confirmLabel={pending?.confirmLabel ?? (pending?.danger ? t('actions.delete') : t('actions.confirm'))}
        confirmVariant={pending?.danger ? 'danger' : 'primary'}
      />
    </ConfirmContext.Provider>
  );
}
