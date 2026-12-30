import { useTranslation } from 'react-i18next';
import { Button, Notice } from '../../ui';
import { differingFields, type DraftField, type ProfileDraft } from './profileDraft';

interface StaleComparisonProps {
  current: ProfileDraft;
  /** What had been entered when the change elsewhere was found. */
  mine: ProfileDraft;
  /** What saving would now send on top of `current`. */
  saving: ProfileDraft;
  onUseCurrent: () => void;
  onUseMine: () => void;
  busy: boolean;
  useMineDisabled: boolean;
}

const LABEL_KEYS: Record<DraftField, string> = {
  name: 'executionProfiles.name',
  label: 'executionProfiles.label',
  harness: 'executionProfiles.harness',
  model: 'executionProfiles.model',
  effort: 'chat:effort',
  permissionMode: 'chat:permission.label',
  extraArgs: 'executionProfiles.args',
};

/** The current profile beside what was entered, for the person to choose between. */
export default function StaleComparison({ current, mine, saving, onUseCurrent, onUseMine, busy, useMineDisabled }: StaleComparisonProps) {
  const { t } = useTranslation(['settings', 'chat']);
  const shown = (draft: ProfileDraft, field: DraftField) => {
    if (field === 'extraArgs') {
      return draft.extraArgs.length === 0 ? t('executionProfiles.defaultValue')
        : <ul className="exec-profile-args">{draft.extraArgs.map((arg, i) => <li key={i}>{arg.value || '""'}</li>)}</ul>;
    }
    if (field === 'permissionMode') return t(`chat:permission.${draft.permissionMode}`);
    return draft[field] || t('executionProfiles.defaultValue');
  };
  const fields = differingFields(current, mine);
  const keptFrom = (field: DraftField) => (differingFields(current, saving).includes(field) ? 'mine' : 'current');

  return (
    <div className="exec-profile-stale" data-focus="answer" tabIndex={-1}>
      <Notice tone="warning" role="alert">{t('executionProfiles.stale.title')}</Notice>
      <table>
        <caption className="sr-only">{t('executionProfiles.stale.caption')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('executionProfiles.stale.field')}</th>
            <th scope="col">{t('executionProfiles.stale.current')}</th>
            <th scope="col">{t('executionProfiles.stale.mine')}</th>
            <th scope="col">{t('executionProfiles.stale.willSave')}</th>
          </tr>
        </thead>
        <tbody>
          {fields.map((field) => (
            <tr key={field}>
              <th scope="row">{t(LABEL_KEYS[field])}</th>
              <td>{shown(current, field)}</td>
              <td>{shown(mine, field)}</td>
              <td>{t(`executionProfiles.stale.${keptFrom(field)}`)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="exec-profile-choices">
        <Button type="button" size="sm" onClick={onUseCurrent} aria-disabled={busy || undefined}>{t('executionProfiles.stale.useCurrent')}</Button>
        <Button type="button" size="sm" variant="primary" onClick={onUseMine} aria-disabled={busy || undefined} disabled={useMineDisabled}>{t('executionProfiles.stale.useMine')}</Button>
      </div>
    </div>
  );
}
