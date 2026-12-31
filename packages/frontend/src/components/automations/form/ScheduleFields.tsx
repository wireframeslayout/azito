import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import FormField from '../../FormField';
import { Button, FormInput, FormSelect, IconButton, SegmentedToggle } from '../../ui';
import { Icon } from '../../ui/Icon';
import { formatRunTime } from '../automationText';
import { scheduleOf, type AutomationDraft } from './draft';
import { useNextRuns } from './useNextRuns';

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0] as const;
const MAX_TIMES = 4;

interface ScheduleFieldsProps {
  draft: AutomationDraft;
  onChange: (changed: Partial<AutomationDraft>) => void;
}

/** When the clock starts it: the days, the times and their zone, with the three times that come next. */
export default function ScheduleFields({ draft, onChange }: ScheduleFieldsProps) {
  const { t, i18n } = useTranslation('automations');
  const zoneId = useId();
  const runs = useNextRuns(scheduleOf(draft));
  const zones = (Intl as typeof Intl & { supportedValuesOf: (key: 'timeZone') => string[] }).supportedValuesOf('timeZone');
  const setTime = (index: number, time: string) => onChange({ times: draft.times.map((old, i) => (i === index ? time : old)) });
  const toggleDay = (day: number, on: boolean) => onChange({ weekdays: on ? [...draft.weekdays, day] : draft.weekdays.filter((d) => d !== day) });
  return (
    <div className="automation-schedule">
      <SegmentedToggle
        size="md"
        wrap
        ariaLabel={t('form.days.label')}
        value={draft.dayMode}
        onChange={(dayMode) => onChange({ dayMode })}
        options={(['daily', 'weekdays', 'custom'] as const).map((value) => ({ value, label: t(`form.days.${value}`) }))}
      />
      {draft.dayMode === 'custom' && (
        <div role="group" aria-label={t('form.days.custom')} className="automation-weekdays">
          {WEEKDAYS.map((day) => (
            <label key={day} className="automation-check">
              <input type="checkbox" checked={draft.weekdays.includes(day)} onChange={(event) => toggleDay(day, event.target.checked)} />
              <span>{t(`form.weekday.${day}`)}</span>
            </label>
          ))}
        </div>
      )}
      <div role="group" aria-label={t('form.times.label')} className="automation-times">
        {draft.times.map((time, index) => (
          <div key={index} className="automation-time">
            <FormInput type="time" value={time} aria-label={t('form.times.item', { number: index + 1 })} onChange={(event) => setTime(index, event.target.value)} />
            {draft.times.length > 1 && (
              <IconButton type="button" title={t('form.times.remove', { number: index + 1 })} aria-label={t('form.times.remove', { number: index + 1 })}
                onClick={() => onChange({ times: draft.times.filter((_, i) => i !== index) })}>
                <Icon name="trash" size={16} />
              </IconButton>
            )}
          </div>
        ))}
        {draft.times.length < MAX_TIMES && <Button type="button" size="sm" onClick={() => onChange({ times: [...draft.times, ''] })}>{t('form.times.add')}</Button>}
      </div>
      <FormField label={t('form.timeZone')} htmlFor={zoneId}>
        <FormSelect id={zoneId} value={draft.timeZone} onChange={(event) => onChange({ timeZone: event.target.value })}>
          {(zones.includes(draft.timeZone) ? zones : [draft.timeZone, ...zones]).map((zone) => <option key={zone} value={zone}>{zone}</option>)}
        </FormSelect>
      </FormField>
      <div className="automation-next" role="status">
        <span className="automation-meta">{t('form.next.label')}</span>
        {runs === null && <span className="automation-meta">{t('form.next.incomplete')}</span>}
        {runs?.kind === 'waiting' && <span className="automation-meta">{t('form.next.waiting')}</span>}
        {runs?.kind === 'failed' && <span className="automation-error">{t('form.next.failed')}</span>}
        {runs?.kind === 'times' && (
          <ul>{runs.times.map((time) => <li key={time}>{formatRunTime(time, i18n.language, draft.timeZone)}</li>)}</ul>
        )}
      </div>
    </div>
  );
}
