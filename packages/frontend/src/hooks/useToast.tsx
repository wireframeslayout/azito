import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { refusedKey } from '../api/readScope';
import { Button } from '../components/ui/Button';
import { useTranslation } from 'react-i18next';
import { CLIENT_REFUSED_EVENT, OPERATOR_REQUIRED_EVENT, type OperatorRequiredEventDetail } from '../api/operatorRequired';

export interface ToastOptions {
  /** A failure: announced assertively (role="alert") instead of politely (role="status"). */
  error?: boolean;
  /** A button in the toast: it then stays longer, and as long as it is pointed at or holds the focus. */
  action?: { label: string; onClick: () => void };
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

/** How far above its resting place from the bottom a toast is, when something is pinned there (see useToastClearance). */
const TOAST_LIFT = '--toast-lift';
const TOAST_BOTTOM = 20;
/** A bar whose lower edge is this close to the bottom of the window is where toasts appear. */
const TOAST_ZONE = 100;

const SHOWN_MS = 3000;
const SHOWN_WITH_ACTION_MS = 10_000;

const REGION_STYLE: React.CSSProperties = { position: 'absolute', bottom: `calc(${TOAST_BOTTOM}px + var(${TOAST_LIFT}, 0px))`, left: '50%', transform: 'translateX(-50%)', zIndex: 300 };

interface ToastState {
  id: number;
  message: string;
  isError: boolean;
  action: ToastOptions['action'];
}

interface ToastBodyProps {
  toast: ToastState;
  /** The person is at it (true) or has left it. */
  onHold: (held: boolean) => void;
  onDone: () => void;
}

function ToastBody({ toast: { message, action }, onHold, onDone }: ToastBodyProps) {
  return (
    <div
      className="raised-surface"
      onPointerEnter={action && (() => onHold(true))}
      onPointerLeave={action && ((e) => { if (!e.currentTarget.contains(document.activeElement)) onHold(false); })}
      onFocus={action && (() => onHold(true))}
      onBlur={action && (() => onHold(false))}
      style={{
        ...(action && { display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }),
        background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 'var(--radius-md)',
        padding: '8px 20px', fontSize: 'var(--font-md)', color: 'var(--text)',
        boxShadow: '0 4px 12px rgba(0,0,0,0.3)', width: 'max-content', maxWidth: 'calc(100vw - 32px)',
      }}
    >
      {message}
      {action && <Button size="sm" onClick={() => { onDone(); action.onClick(); }}>{action.label}</Button>}
    </div>
  );
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation('common');
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastIdRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hideAfter = useCallback((ms: number) => {
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setToast(null), ms);
  }, []);
  const showToast = useCallback((msg: string, options?: ToastOptions) => {
    // A new id replaces the element, so the same text shown again is announced again.
    toastIdRef.current += 1;
    setToast({ id: toastIdRef.current, message: msg, isError: options?.error === true, action: options?.action });
    hideAfter(options?.action ? SHOWN_WITH_ACTION_MS : SHOWN_MS);
  }, [hideAfter]);
  const body = toast && (
    <ToastBody
      key={toast.id}
      toast={toast}
      onHold={(held) => (held ? clearTimeout(timerRef.current) : hideAfter(SHOWN_WITH_ACTION_MS))}
      onDone={() => setToast(null)}
    />
  );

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
    const refused = () => showToast(t(refusedKey()), { error: true });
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
      <div role="status" style={REGION_STYLE}>{toast && !toast.isError && body}</div>
      <div role="alert" style={REGION_STYLE}>{toast?.isError && body}</div>
    </ToastContext.Provider>
  );
}

/** Keeps toasts above a bar pinned to the bottom of the window, so that they never cover its buttons. */
export function useToastClearance(bar: React.RefObject<HTMLElement | null>, shown: boolean): void {
  useEffect(() => {
    if (!shown) return undefined;
    const root = document.documentElement;
    const place = () => {
      const box = bar.current?.getBoundingClientRect();
      const lift = box && box.bottom > window.innerHeight - TOAST_ZONE ? Math.max(0, window.innerHeight - box.top + 8 - TOAST_BOTTOM) : 0;
      root.style.setProperty(TOAST_LIFT, `${lift}px`);
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      root.style.removeProperty(TOAST_LIFT);
    };
  });
}
