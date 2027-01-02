import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../../api/contractClient';
import { useIsReadOnly } from '../../../hooks/useAuthSelf';
import { useToast } from '../../../hooks/useToast';
import type { ContextMenuItem } from '../../ContextMenu';
import type { HeadingPanel } from '../../transcript/headingPanel';
import MessagesButton, { messageCount } from './MessagesButton';
import MessagingDialog, { type RestartControl } from './MessagingDialog';
import type { MessagesOverview } from './types';
import { useMessagesOverview } from './useMessagesOverview';

interface Options {
  /** The conversation's W-number; null where nothing of messaging is offered. */
  number: string | null;
  /** Changes when the conversation went on. */
  changeSignal: string | null;
  /** Starting the window of this number again; absent where that does not turn delivery on. */
  restart?: RestartControl;
  /** Holds the heading's menu button: where the focus goes when the count button is gone. */
  menuRef: RefObject<HTMLElement | null>;
}

interface Dialog {
  id: number;
  number: string;
  /** Asked from the switch under the list: the count button stays behind the dialog. */
  fromList: boolean;
  /** What the text is made of: the read made on opening, so that it does not change under the reader. */
  facts: Pick<MessagesOverview, 'wakes' | 'asksPermission'> | null;
  loadError: string | null;
  confirmed: boolean;
  restartNeeded: boolean;
  error: string | null;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** What a conversation puts on the screen for its messages: the heading's button, the menu's item and the dialog. */
export function useMessagingView({ number: asked, changeSignal, restart, menuRef }: Options): {
  /** The count and the list under it; null while nothing is counted. */
  panel: HeadingPanel | null;
  menuItem: ContextMenuItem | null;
  dialog: ReactNode;
} {
  const { t } = useTranslation('chat');
  const { showToast } = useToast();
  const readOnly = useIsReadOnly();
  const number = readOnly ? null : asked;
  const [openFor, setOpenFor] = useState<string | null>(null);
  const open = number !== null && openFor === number;
  const { data, status, stale, refresh, applyEnabled } = useMessagesOverview(number, changeSignal, open);
  const [sending, setSending] = useState<{ number: string; enabled: boolean } | null>(null);
  const inFlight = useRef(new Set<string>());
  const [offError, setOffError] = useState<{ number: string; text: string } | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const dialogs = useRef(0);
  const openRef = useRef(open);
  openRef.current = open;

  const busy = sending !== null && sending.number === number;
  const enabled = busy ? sending.enabled : data?.enabled === true;

  /** Null when a request for this conversation is already on its way. The request is never taken back. */
  const put = async (target: string, value: boolean): Promise<{ restartNeeded: boolean } | null> => {
    if (inFlight.current.has(target)) return null;
    inFlight.current.add(target);
    setSending({ number: target, enabled: value });
    try {
      const answer = await callApiWithStatus('PUT /api/messages/enabled', { body: { number: target, enabled: value } });
      if (answer.status !== 200) throw new Error((answer.body as { error: string }).error);
      const body = answer.body as { enabled: boolean; restartNeeded: boolean };
      applyEnabled(target, body.enabled);
      void refresh();
      return body;
    } finally {
      inFlight.current.delete(target);
      setSending((now) => (now?.number === target ? null : now));
    }
  };

  const turnOff = (target: string) => {
    setOffError(null);
    put(target, false).catch((err: unknown) => {
      const text = t('messaging.offFailed', { error: messageOf(err) });
      if (openRef.current) setOffError({ number: target, text });
      else showToast(text, { error: true });
    });
  };

  const update = (id: number, change: (now: Dialog) => Dialog | null) => setDialog((now) => (now?.id === id ? change(now) : now));

  /** Read anew for each confirmation: what was read before may no longer be so. */
  const load = async (id: number) => {
    update(id, (now) => ({ ...now, loadError: null }));
    const answer = await refresh();
    if (!answer) return;
    update(id, (now) => {
      if ('error' in answer) return { ...now, loadError: answer.error };
      return answer.data.enabled ? null : { ...now, facts: { wakes: answer.data.wakes, asksPermission: answer.data.asksPermission } };
    });
  };

  const ask = (target: string, fromList: boolean) => {
    const id = ++dialogs.current;
    setDialog({ id, number: target, fromList, facts: null, loadError: null, confirmed: false, restartNeeded: false, error: null });
    void load(id);
  };

  const turnOn = async ({ id, number: target }: Dialog) => {
    update(id, (now) => ({ ...now, confirmed: true, error: null }));
    try {
      const answer = await put(target, true);
      if (answer) update(id, (now) => (answer.restartNeeded ? { ...now, restartNeeded: true } : null));
    } catch (err) {
      update(id, (now) => ({ ...now, error: messageOf(err) }));
    }
  };

  const shownDialog = dialog && dialog.number === number && data?.available !== false ? dialog : null;
  // Turned on elsewhere while this was asking: there is nothing left to ask.
  if (shownDialog && !shownDialog.confirmed && data?.enabled) setDialog(null);

  const offered = number !== null && status !== 'unsupported' && data?.available !== false;
  const menuItem: ContextMenuItem | null = offered ? {
    label: t('messaging.toggle'),
    checkable: true,
    selected: enabled,
    disabled: busy || !data,
    onClick: () => (enabled ? turnOff(number) : ask(number, false)),
  } : null;

  // It stays while its list, or what the list asked, is open: turning messaging off may leave nothing to count.
  const counted = number !== null && data !== null && (open || shownDialog?.fromList === true || data.enabled || data.peers.length > 0);

  const wasCounted = useRef(counted);
  useEffect(() => {
    const gone = wasCounted.current && !counted;
    wasCounted.current = counted;
    // Later: what closed may still hold the page inert, or give the focus back itself.
    if (gone) setTimeout(() => { if (document.activeElement === document.body) menuRef.current?.querySelector('button')?.focus(); });
  }, [counted, menuRef]);

  const onOpenChange = (next: boolean) => { setOffError(null); setOpenFor(next ? number : null); };
  const panel: HeadingPanel | null = counted ? {
    render: (anchorRef) => (
      <MessagesButton
        key={number}
        anchorRef={anchorRef}
        overview={data}
        open={open}
        onOpenChange={onOpenChange}
        stale={stale}
        onRetry={() => void refresh()}
        toggle={{
          checked: enabled,
          busy,
          error: offError?.number === number ? offError.text : undefined,
          onChange: (next) => (next ? ask(number, true) : turnOff(number)),
        }}
      />
    ),
    open,
    close: () => onOpenChange(false),
    row: { label: t('messaging.button', { count: messageCount(data) }), count: messageCount(data), alert: false, open: () => onOpenChange(true) },
  } : null;

  const focusHome = useCallback(() => menuRef.current?.querySelector('button') ?? null, [menuRef]);

  return {
    panel,
    menuItem,
    dialog: shownDialog ? (
      <MessagingDialog
        key={shownDialog.id}
        facts={shownDialog.facts}
        loadError={shownDialog.loadError}
        onRetry={() => void load(shownDialog.id)}
        sending={busy}
        error={shownDialog.error}
        restartNeeded={shownDialog.restartNeeded}
        // A number read as another one is a CLI window of a chat, where starting the window again changes nothing.
        restart={data?.number === shownDialog.number ? restart : undefined}
        onConfirm={() => void turnOn(shownDialog)}
        onClose={() => setDialog(null)}
        fallbackFocusTo={focusHome}
      />
    ) : null,
  };
}
