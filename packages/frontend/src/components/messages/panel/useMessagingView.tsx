import { useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../../api/contractClient';
import { useIsReadOnly } from '../../../hooks/useAuthSelf';
import { useToast } from '../../../hooks/useToast';
import type { ContextMenuItem } from '../../ContextMenu';
import MessagesButton from './MessagesButton';
import MessagingDialog, { type RestartControl } from './MessagingDialog';
import type { MessagesOverview } from './pendingContract';
import { useMessagesOverview } from './useMessagesOverview';

interface Options {
  /** The conversation's W-number; null where nothing of messaging is offered. */
  number: string | null;
  /** Changes when the conversation went on. */
  changeSignal: string | null;
  /** Starting the window of this number again; absent where that does not turn delivery on. */
  restart?: RestartControl;
}

type Facts = Pick<MessagesOverview, 'wakes' | 'asksPermission'>;

interface Dialog {
  id: number;
  number: string;
  /** What the text is made of: fixed at the first read seen, so that it does not change under the reader. */
  facts: Facts | null;
  restartNeeded: boolean;
  error: string | null;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** What a conversation puts on the screen for its messages: the heading's button, the menu's item and the dialog. */
export function useMessagingView({ number: asked, changeSignal, restart }: Options): {
  button: ReactNode;
  menuItem: ContextMenuItem | null;
  dialog: ReactNode;
} {
  const { t } = useTranslation('chat');
  const { showToast } = useToast();
  const readOnly = useIsReadOnly();
  const number = readOnly ? null : asked;
  const [openFor, setOpenFor] = useState<string | null>(null);
  const open = number !== null && openFor === number;
  const { data, status, stale, refresh } = useMessagesOverview(number, changeSignal, open);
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
      await refresh();
      return answer.body;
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

  const ask = (target: string) => setDialog({ id: ++dialogs.current, number: target, facts: null, restartNeeded: false, error: null });

  const turnOn = async ({ id, number: target }: Dialog) => {
    const update = (change: (now: Dialog) => Dialog | null) => setDialog((now) => (now?.id === id ? change(now) : now));
    update((now) => ({ ...now, error: null }));
    try {
      const answer = await put(target, true);
      if (answer) update((now) => (answer.restartNeeded ? { ...now, restartNeeded: true } : null));
    } catch (err) {
      update((now) => ({ ...now, error: messageOf(err) }));
    }
  };

  const shownDialog = dialog && dialog.number === number ? dialog : null;
  if (shownDialog && !shownDialog.facts && data) {
    setDialog({ ...shownDialog, facts: { wakes: data.wakes, asksPermission: data.asksPermission } });
  }

  const offered = number !== null && status !== 'unsupported' && data?.available !== false;
  const menuItem: ContextMenuItem | null = offered ? {
    label: t('messaging.toggle'),
    checkable: true,
    selected: enabled,
    disabled: busy,
    onClick: () => (enabled ? turnOff(number) : ask(number)),
  } : null;

  // It stays while its panel is open, even when turning messaging off leaves nothing to count.
  const button = number !== null && data && (open || data.enabled || data.peers.length > 0) ? (
    <MessagesButton
      key={number}
      overview={data}
      open={open}
      onOpenChange={(next) => { setOffError(null); setOpenFor(next ? number : null); }}
      stale={stale}
      onRetry={() => void refresh()}
      toggle={{
        checked: enabled,
        busy,
        error: offError?.number === number ? offError.text : undefined,
        onChange: (next) => (next ? ask(number) : turnOff(number)),
      }}
    />
  ) : null;

  return {
    button,
    menuItem,
    dialog: shownDialog && data?.available !== false ? (
      <MessagingDialog
        key={shownDialog.id}
        facts={shownDialog.facts}
        loadFailed={status === 'failed'}
        onRetry={() => void refresh()}
        sending={busy}
        error={shownDialog.error}
        restartNeeded={shownDialog.restartNeeded}
        // A number read as another one is a CLI window of a chat, where starting the window again changes nothing.
        restart={data?.number === shownDialog.number ? restart : undefined}
        onConfirm={() => void turnOn(shownDialog)}
        onClose={() => setDialog(null)}
      />
    ) : null,
  };
}
