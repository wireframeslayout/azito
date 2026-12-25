import { useTranslation } from 'react-i18next';
import MarkdownRenderer from '../MarkdownRenderer';
import { Button, Notice, Spinner } from '../ui';
import { StopButton } from '../transcript/StopButton';
import { isWritten, type Streaming } from './streamText';
import type { SessionDetail } from './sessionTypes';
import type { TranscriptEntry } from '../transcript/transcriptTypes';
import type { useSessionControls } from './useSessionControls';

interface SessionActivityProps {
  detail: SessionDetail;
  entries: TranscriptEntry[];
  streaming: Streaming;
  /** Texts of the messages sent from this screen, by their ID: the hub does not give them back. */
  sentTexts: ReadonlyMap<string, string>;
  controls: ReturnType<typeof useSessionControls>;
}

/** Below the last entry of a conversation: what is being written, what waits, what went wrong and what can be stopped. */
export default function SessionActivity({ detail, entries, streaming, sentTexts, controls }: SessionActivityProps) {
  const { t } = useTranslation('chat');
  const { session, turns } = detail;
  const ordered = [...turns].sort((a, b) => a.id - b.id);
  const last = ordered.at(-1);
  const queued = ordered.filter((turn) => turn.state === 'accepted');
  const broken = ordered.find((turn) => turn.state === 'broken' && turn.resolution === null);
  const text = streaming.text && !isWritten(streaming.text, entries) ? streaming.text : '';

  return (
    <div className="chat-activity">
      {text && <div className="chat-streaming"><MarkdownRenderer content={text} /></div>}
      {session.activity === 'running' && (
        <div className="chat-running">
          <Spinner size={14} />
          <span role="status">{streaming.tool ? t('running.tool', { name: streaming.tool }) : t('running.thinking')}</span>
          <StopButton onStop={controls.interrupt} />
        </div>
      )}
      {queued.length > 0 && (
        <ul className="chat-queue" aria-label={t('queue', { count: queued.length })}>
          {queued.map((turn) => <li key={turn.id}><span className="chat-hint">{t('queued')}</span> {sentTexts.get(turn.commandId) ?? ''}</li>)}
        </ul>
      )}
      {session.background.length > 0 && (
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
      {broken && (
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
      {last?.state === 'failed' && <Notice tone="danger" role="alert" sub={last.reason ?? undefined}>{t('failed')}</Notice>}
      {last?.notices.map((notice, index) => {
        if (notice.kind === 'conversation_reset') return null;
        return (
          <Notice key={index} tone="info">
            {notice.kind === 'request_refused' ? t('notices.requestRefused', { tool: notice.tool }) : t('notices.backgroundEnded', { tasks: notice.tasks.join(', ') })}
          </Notice>
        );
      })}
      {session.problem === 'conversation_conflict' && <Notice tone="danger" role="alert">{t('problem.conversation_conflict')}</Notice>}
    </div>
  );
}
