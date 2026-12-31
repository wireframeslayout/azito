import { useTranslation } from 'react-i18next';
import FormField from '../../FormField';
import { Button, FormSelect, Notice, VisibleText } from '../../ui';
import type { ExecutionProfileList, ServerChoice, WorkflowList } from './useStartChoices';

export function WorkflowField({ id, list, value, onChange, reasonOf, error }: {
  id: string; list: WorkflowList; value: string; onChange: (name: string) => void;
  /** Why a workflow cannot be chosen here, or null when it can. */
  reasonOf?: (name: string) => string | null;
  error?: string;
}) {
  const { t } = useTranslation('workspace');
  const loaded = new Set(list.workflows.map((entry) => entry.workflow.name));
  const broken = list.problems.filter((problem) => problem.name === null || !loaded.has(problem.name));
  const description = list.workflows.find((entry) => entry.workflow.name === value)?.workflow.description;
  return (
    <FormField label={t('workflow.start.workflow')} htmlFor={id} error={error}>
      {list.workflows.length === 0 && <Notice tone="info">{t('workflow.start.noWorkflows')}</Notice>}
      {(list.workflows.length > 0 || broken.length > 0) && (
        <FormSelect id={id} value={value} onChange={(event) => onChange(event.target.value)}>
          <option value="" disabled>{t('workflow.start.chooseWorkflow')}</option>
          {list.workflows.map(({ workflow }) => {
            const reason = reasonOf?.(workflow.name) ?? null;
            return (
              <option key={workflow.name} value={workflow.name} disabled={reason !== null}>
                {reason === null ? workflow.label : `${workflow.label} — ${reason}`}
              </option>
            );
          })}
          {broken.filter((problem) => problem.name !== null).map((problem) => (
            <option key={`${problem.layer}:${problem.name}`} value={problem.name!} disabled>{t('workflow.start.broken', { name: problem.name })}</option>
          ))}
        </FormSelect>
      )}
      {description && <p className="workflow-meta"><VisibleText text={description} /></p>}
      {broken.map((problem, index) => (
        <p key={index} className="workflow-meta">
          <VisibleText text={t('workflow.start.brokenReason', { name: problem.name ?? problem.layer, reason: problem.reason })} />
        </p>
      ))}
    </FormField>
  );
}

export function ProfileField({ id, list, value, onChange, onSettings }: {
  id: string; list: ExecutionProfileList; value: string; onChange: (name: string) => void; onSettings: () => void;
}) {
  const { t } = useTranslation('workspace');
  return (
    <FormField label={t('workflow.start.profile')} htmlFor={id}>
      {list.length === 0 ? (
        <Notice tone="info" action={<Button size="sm" onClick={onSettings}>{t('workflow.start.openSettings')}</Button>}>
          {t('workflow.start.noProfiles')}
        </Notice>
      ) : (
        <FormSelect id={id} value={value} onChange={(event) => onChange(event.target.value)}>
          <option value="" disabled>{t('workflow.start.chooseProfile')}</option>
          {list.map((entry) => <option key={entry.name} value={entry.name}>{entry.label}</option>)}
        </FormSelect>
      )}
    </FormField>
  );
}

export function ServerField({ id, servers, value, onChange }: { id: string; servers: ServerChoice[]; value: string; onChange: (name: string) => void }) {
  const { t } = useTranslation('workspace');
  return (
    <FormField label={t('workflow.start.server')} htmlFor={id}>
      {value === '' && <Notice tone="warning">{t('workflow.start.noServer')}</Notice>}
      <FormSelect id={id} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="" disabled>{t('workflow.start.chooseServer')}</option>
        {servers.map((server) => (
          <option key={server.name} value={server.name} disabled={server.unusable !== null}>
            {server.unusable === null ? server.name : t(`workflow.start.unusable.${server.unusable}`, { server: server.name })}
          </option>
        ))}
      </FormSelect>
      <p className="workflow-meta">{t('workflow.start.hubOnly')}</p>
    </FormField>
  );
}
