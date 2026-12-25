import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CLIENT_REFUSED_EVENT, OPERATOR_REQUIRED_EVENT, type OperatorRequiredEventDetail } from '../api/operatorRequired';

export interface ToastOptions {
  /** A failure: announced assertively (role="alert") instead of politely (role="status"). */
  error?: boolean;
}

interface ToastContextValue {
  showToast: (msg: string, options?: ToastOptions) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used within ToastProvider');
  return ctx;
}

const REGION_STYLE: React.CSSProperties = { position: 'absolute', bottom: 20, left: '50%', transform: 'translateX(-50%)', zIndex: 300 };

function ToastBody({ message }: { message: string }) {
  return (
    <div className="raised-surface" style={{
      background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 'var(--radius-md)',
      padding: '8px 20px', fontSize: 'var(--font-md)', color: 'var(--text)',
      boxShadow: '0 4px 12px rgba(0,0,0,0.3)', width: 'max-content', maxWidth: 'calc(100vw - 32px)',
    }}>
      {message}
    </div>
  );
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation('common');
  const [toast, setToast] = useState<{ id: number; message: string; isError: boolean } | null>(null);
  const toastIdRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const showToast = useCallback((msg: string, options?: ToastOptions) => {
    // A new id replaces the element, so the same text shown again is announced again.
    toastIdRef.current += 1;
    setToast({ id: toastIdRef.current, message: msg, isError: options?.error === true });
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setToast(null), 3000);
  }, []);

  // Issue #28 Phase D-1: the browser normally runs as an `operator`
  // principal and should never see this 403 — it surfaces only when the
  // stored token is actually task-shaped (see api/operatorRequired.ts's doc
  // comment). Reported via a plain `window` event because api/client.ts is
  // not a React component and cannot call `showToast` directly.
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<OperatorRequiredEventDetail>).detail;
      showToast(t('errors.operatorRequired', { operation: detail.operation }), { error: true });
    };
    const refused = () => showToast(t('errors.clientRefused'), { error: true });
    window.addEventListener(OPERATOR_REQUIRED_EVENT, handler);
    window.addEventListener(CLIENT_REFUSED_EVENT, refused);
    return () => {
      window.removeEventListener(OPERATOR_REQUIRED_EVENT, handler);
      window.removeEventListener(CLIENT_REFUSED_EVENT, refused);
    };
  }, [showToast, t]);

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      {/* Both regions stay mounted: a live region added together with its text is not announced. */}
      <div role="status" style={REGION_STYLE}>{toast && !toast.isError && <ToastBody key={toast.id} message={toast.message} />}</div>
      <div role="alert" style={REGION_STYLE}>{toast?.isError && <ToastBody key={toast.id} message={toast.message} />}</div>
    </ToastContext.Provider>
  );
}
