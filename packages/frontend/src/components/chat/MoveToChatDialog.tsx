import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useCrossProjectNavigation } from '../../hooks/useCrossProjectNavigation';
import Modal from '../Modal';
import { Button, Notice, VisibleText } from '../ui';
import { ConversationChoice } from './ConversationChoice';
import PermissionModeField from './PermissionModeField';
import { sessionErrorText, type SessionRefusal } from './sessionErrors';
import { useMoveToChat, type MoveTarget } from './useMoveToChat';
import './chat.css';

/** The refusals that have their own wording here: what to do next differs from sending a message or going back. */
const MOVE_CODES: ReadonlySet<string> = new Set([
  'background_running', 'busy', 'config_dir_unknown', 'config_dir_unsupported', 'conversation_missing', 'conversation_taken', 'conversation_unidentified',
  'input_unreadable', 'multiple_claude', 'record_unreadable', 'screen_unavailable', 'terminal_occupied', 'trust_required', 'waiting_input',
  'window_gone', 'window_sleeping', 'window_unreadable',
]);

interface MoveToChatDialogProps {
  target: MoveTarget;
  onClose: () => void;
  /** Show the window as a chat without moving it. */
  onLookOnly: () => void;
  onMoved: () => void;
}

/** Asks before a terminal window's conversation is moved into a chat, and says why when it cannot be. */
export default function MoveToChatDialog({ target, onClose, onLookOnly, onMoved }: MoveToChatDialogProps) {
  const { t } = useTranslation(['chat', 'common']);
  const { openChat } = useCrossProjectNavigation();
  const move = useMoveToChat(target, (session) => {
    onMoved();
    openChat(session.projectId, session.id, session.title);
  });
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void move.check();
  });

  if (move.choosing) return <ConversationChoice handoff={move} />;
  const { stage } = move;
  const lookOnly = <Button onClick={() => { onClose(); onLookOnly(); }} disabled={stage.kind === 'moving'}>{t('move.lookOnly')}</Button>;
  const refusal = stage.kind === 'refused' ? stage.refusal : null;
  const sessionId = refusal?.sessionId;

  return (
    <Modal
      title={t('move.title')}
      open
      onClose={onClose}
      busy={stage.kind === 'moving'}
      maxWidth={480}
      actions={(
        <>
          {lookOnly}
          {refusal?.code === 'trust_required' && refusal.path !== undefined && (
            <Button variant="primary" onClick={() => void move.trust(refusal.path!)}>{t('trust.confirm')}</Button>
          )}
          {sessionId !== undefined && (
            <Button variant="primary" onClick={() => { onClose(); openChat(target.projectId, sessionId, null); }}>{t('move.openChat')}</Button>
          )}
          {refusal && sessionId === undefined && refusal.code !== 'trust_required' && (
            <Button variant="primary" onClick={() => void move.check()}>{t('move.again')}</Button>
          )}
          {(stage.kind === 'confirm' || stage.kind === 'moving') && (
            <Button variant="primary" onClick={() => void move.move()} loading={stage.kind === 'moving'}>{t('move.confirm')}</Button>
          )}
        </>
      )}
    >
      {stage.kind === 'checking' && <p className="chat-hint" role="status">{t('move.checking')}</p>}
      {(stage.kind === 'confirm' || stage.kind === 'moving') && (
        <div className="chat-move">
          <ul className="chat-move-steps">
            <li>{t('move.ends')}</li>
            <li>{t('move.closes')}</li>
            <li>{t('move.back')}</li>
            <li>{t('move.schedules')}</li>
          </ul>
          {stage.kind === 'confirm' && stage.draft !== null && (
            <Notice tone="warning">
              {t('move.draft')}
              <div className="chat-request-path"><VisibleText text={stage.draft} /></div>
            </Notice>
          )}
          <PermissionModeField value={move.permissionMode} onChange={move.setPermissionMode} />
          <label className="chat-move-skip">
            <input type="checkbox" checked={move.skipNext} onChange={(e) => move.setSkipNext(e.target.checked)} />
            {t('move.skipNext')}
          </label>
        </div>
      )}
      {refusal && <Refusal refusal={refusal} />}
    </Modal>
  );
}

function Refusal({ refusal }: { refusal: SessionRefusal }) {
  const { t } = useTranslation('chat');
  const text = refusal.code && MOVE_CODES.has(refusal.code)
    ? t(`move.refusals.${refusal.code}`, { path: refusal.path })
    : sessionErrorText(t, refusal);
  return (
    <Notice tone="danger" role="alert">
      {text}
      {(refusal.tasks ?? refusal.processes ?? []).map((item) => <div key={item} className="chat-request-path"><VisibleText text={item} /></div>)}
    </Notice>
  );
}
