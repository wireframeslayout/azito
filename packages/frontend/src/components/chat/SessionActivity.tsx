import { useTranslation } from 'react-i18next';
import { anyAttachment, mediaBlockOf, splitMessage } from '../../lib/messageAttachments';
import MediaBlocks from '../transcript/MediaBlocks';
import { discard, resend } from '../../lib/chatOutbox';
import MarkdownRenderer from '../MarkdownRenderer';
import { Badge, Button, Notice, Spinner } from '../ui';
import { StopButton } from '../transcript/StopButton';
import { isWritten, NOTHING } from './streamText';
import { useStreaming, type StreamStore } from './useSessionStream';
import type { SessionDetail } from './sessionTypes';
import type { TranscriptEntry } from '../transcript/transcriptTypes';
import type { useSessionControls } from './useSessionControls';
import type { Pending } from './pendingMessages';
import type { ChatCapabilities } from '../transcript/chatCapabilities';
import RequestCards from './requests/RequestCards';
import type { StopSchedules } from './useStopSchedules';

interface SessionActivityProps {
  detail: SessionDetail;
  entries: TranscriptEntry[];
  /** What has been written and is not in the record yet. */
  pending: Pending;
  stream: StreamStore;
  controls: ReturnType<typeof useSessionControls>;
  onSettled: () => void;
  capabilities: ChatCapabilities;
  stopSchedules: StopSchedules;
  /** Whether the conversation is seen. */
  onScreen: boolean;
}

/** A message on its way, with what is attached to it. */
function QueuedMessage({ message, messageId }: { message: string; messageId: string }) {
  const { text, attachments } = splitMessage(message, anyAttachment);
  const blocks = attachments.map(mediaBlockOf);
  const imageKeys = blocks.filter((block) => block.mediaType.startsWith('image/') && block.state !== 'unsupported')
    .map((_, index) => `${messageId}:${index}`);
  return (
    <>
      {text !== '' && <p>{text}</p>}
      {attachments.length > 0 && <MediaBlocks blocks={blocks} imageKeys={imageKeys} />}
    </>
  );
}

/** Below the last entry of a conversation: what is being written, what waits, what went wrong and what can be stopped. */
export default function SessionActivity({ detail, entries, pending, stream, controls, onSettled, capabilities, stopSchedules, onScreen }: SessionActivityProps) {
  const { t } = useTranslation('chat');
  const { session, turns } = detail;
  const written = useStreaming(stream);
  // While the CLI has the conversation the chat only reads it: nothing here operates.
  const inCli = capabilities.handoff === 'to_chat';
  const going = !inCli && (session.activity === 'running' || session.activity === 'waiting');
  const streaming = going && capabilities.streaming ? written : NOTHING;
  const last = turns.at(-1);
  const { queued } = pending;
  const broken = turns.find((turn) => turn.state === 'broken' && turn.resolution === null);
  // The messages of a fork that was cut off before it could take them, in the order they were sent: the record has none.
  const unsent = session.problem === 'fork_incomplete' ? turns.filter((turn) => turn.text) : [];
  const text = streaming.text && !isWritten(streaming, entries) ? streaming.text : '';
  const applied = inCli ? null : session.applied;
  const permissionWaits = applied && applied.permissionMode !== session.permissionMode;
  // The running agent is not started again while it holds something a new start would not have.
  const settingsWait = applied && (applied.model !== session.model || applied.effort !== session.effort)
    && session.schedules.some((schedule) => !schedule.survivesRestart);

  return (
    <div className="chat-activity">
      {text && <div className="chat-streaming"><MarkdownRenderer content={text} /></div>}
      {!inCli && <RequestCards sessionId={session.id} requests={detail.requests} latestTurnId={last?.id ?? null} running={going} onSettled={onSettled} onScreen={onScreen} />}
      {going && (
        <div className="chat-running">
          <Spinner size={14} />
          <span role="status">{session.activity === 'waiting' ? t('activity.waiting') : streaming.tool ? t('running.tool', { name: streaming.tool }) : t('running.thinking')}</span>
          <StopButton onStop={controls.interrupt} />
        </div>
      )}
      {queued.length > 0 && (
        <ul className="chat-queue" aria-label={t('queue', { count: queued.length })}>
          {queued.map((message) => (
            <li key={message.key} className="chat-waiting">
              {message.state === 'sending' && <><Spinner size={12} /><Badge tone="neutral">{t('sending')}</Badge></>}
              {message.state === 'waiting' && <Badge tone="orange">{t('queued')}</Badge>}
              {message.state === 'unconfirmed' && <Badge tone="orange">{t('unconfirmed.title')}</Badge>}
              <QueuedMessage message={message.text} messageId={message.commandId ?? message.key} />
              {message.state === 'unconfirmed' && message.id !== undefined && (
                <>
                  {message.error && <p className="chat-hint">{message.error}</p>}
                  {capabilities.resendable && (
                    <div className="chat-actions">
                      <Button size="sm" variant="primary" onClick={() => resend(session.id, message.id!)}>{t('unconfirmed.resend')}</Button>
                      <Button size="sm" onClick={() => discard(session.id, message.id!)}>{t('unconfirmed.discard')}</Button>
                    </div>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {!inCli && session.background.length > 0 && (
        <section className="chat-background" aria-label={t('background.title')}>
          <span className="chat-field-label">{t('background.title')}</span>
          <ul>
            {session.background.map((task) => (
              <li key={task.id}>
                <span>{task.description || task.id}</span>
                <Button size="sm" onClick={() => void controls.stopBackground(task.id)} disabled={controls.busy} aria-label={t('background.stopLabel', { name: task.description || task.id })}>{t('background.stop')}</Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {permissionWaits && (
        <Notice tone="warning" role="status">
          {/* A change to no prompts waits for the next start; a stricter one starts the agent again as soon as it is free. */}
          {t(session.permissionMode === 'bypassPermissions' ? 'notices.permissionNextStart' : 'notices.permissionPending', { mode: t(`permission.${applied.permissionMode}`) })}
        </Notice>
      )}
      {settingsWait && <Notice tone="info" role="status">{t('notices.settingsAfterSchedule')}</Notice>}
      {!inCli && broken && (
        <Notice
          tone="warning"
          role="alert"
          sub={broken.reason ?? undefined}
          action={(
            <div className="chat-actions">
              <Button size="sm" variant="primary" onClick={() => void controls.resolve(broken.id, 'continue')} disabled={controls.busy}>{t('broken.continue')}</Button>
              <Button size="sm" onClick={() => void controls.resolve(broken.id, 'end')} disabled={controls.busy}>{t('broken.end')}</Button>
            </div>
          )}
        >
          {t('broken.title')}
        </Notice>
      )}
      {last?.state === 'failed' && last.reason !== session.problem && <Notice tone="danger" role="alert" sub={last.reason ?? undefined}>{t('failed')}</Notice>}
      {last?.notices.map((notice, index) => {
        switch (notice.kind) {
          case 'conversation_reset':
            return null;
          case 'tools_unavailable':
            return <Notice key={index} tone="warning">{t(`notices.toolsUnavailable.${notice.reason}`)}</Notice>;
          case 'processes_maybe_left':
            return <Notice key={index} tone="info">{t('notices.processesMaybeLeft', { pids: notice.pids.join(', ') })}</Notice>;
          case 'background_ended':
            return <Notice key={index} tone="info">{t('notices.backgroundEnded', { tasks: notice.tasks.join(', ') })}</Notice>;
          case 'schedules_lost':
            return <Notice key={index} tone="warning">{t('notices.schedulesLost', { tasks: notice.descriptions.join(', ') })}</Notice>;
          case 'schedules_unreadable':
            return <Notice key={index} tone="warning">{t('notices.schedulesUnreadable')}</Notice>;
          case 'schedules_copied':
            return (
              <Notice
                key={index}
                tone="warning"
                action={!inCli && (session.schedules.length > 0 || session.schedulesUnknown) ? (
                  <Button size="sm" onClick={() => void stopSchedules.stop()} disabled={stopSchedules.asked || stopSchedules.disabled}>
                    {t(stopSchedules.asked ? 'schedules.asked' : 'schedules.stopAll')}
                  </Button>
                ) : undefined}
              >
                {t('notices.schedulesCopied')}
              </Notice>
            );
          case 'schedules_uncounted':
            return <Notice key={index} tone="warning">{t('notices.schedulesUncounted')}</Notice>;
          case 'schedules_unsaved':
            return <Notice key={index} tone="warning">{t('notices.schedulesUnsaved')}</Notice>;
          case 'schedules_stopped':
            return <Notice key={index} tone="warning">{t('notices.schedulesStopped')}</Notice>;
          case 'request_refused':
            return <Notice key={index} tone="warning">{t('notices.requestRefused')}</Notice>;
        }
      })}
      {session.problem && (
        <Notice tone="danger" role="alert" sub={unsent.length > 0 && <>{t('fork.unsent')}{unsent.map((turn) => <span key={turn.id} className="fork-unsent">{turn.text}</span>)}</>}>
          {t(`problem.${session.problem}`)}
        </Notice>
      )}
    </div>
  );
}
