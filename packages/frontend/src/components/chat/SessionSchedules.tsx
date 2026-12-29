import { useTranslation } from 'react-i18next';
import { formatEntryTimestamp } from '../transcript/transcriptFormat';
import { Button, VisibleText } from '../ui';
import { scheduleName } from './scheduleWarning';
import type { ChatSession } from './sessionTypes';
import type { StopSchedules } from './useStopSchedules';

/** What the agent will do later, under the conversation's header; nothing when there is nothing to say. */
export default function SessionSchedules({ session, stop }: { session: ChatSession; stop: StopSchedules }) {
  const { t, i18n } = useTranslation('chat');
  const { schedules, schedulesUnknown } = session;
  if (schedules.length === 0 && !schedulesUnknown) return null;

  const when = ({ nextFireAt, recurring, humanSchedule }: ChatSession['schedules'][number]) => (
    nextFireAt === null ? humanSchedule : [
      t('schedules.next', { time: formatEntryTimestamp(new Date(nextFireAt).toISOString(), i18n.language) }),
      recurring ? humanSchedule : t('schedules.once'),
    ].join(' ・ ')
  );

  return (
    <section className="chat-background chat-schedules" aria-label={t('schedules.title')}>
      <div className="chat-schedules-head">
        <span className="chat-field-label">{t('schedules.title')}</span>
        <Button size="sm" onClick={() => void stop.stop()} disabled={stop.asked || stop.disabled}>
          {t(stop.asked ? 'schedules.asked' : 'schedules.stopAll')}
        </Button>
      </div>
      {schedulesUnknown && <p className="chat-hint" role="status">{t('schedules.unknown')}</p>}
      {schedules.length > 0 && (
        // Focusable, so that a long list can be scrolled with the keyboard.
        <ul tabIndex={0} aria-label={t('schedules.title')}>
          {schedules.map((schedule) => (
            <li key={schedule.id}>
              <span><VisibleText text={scheduleName(schedule)} /></span>
              <span className="chat-hint">{when(schedule)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
