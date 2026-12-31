import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { automationRuleProblems, type AutomationRuleCode, type AutomationRuleWorkflow } from '@azito/shared';
import type { AutomationView } from '@azito/contract';
import BranchInput from '../../BranchInput';
import FormField from '../../FormField';
import { Button, FormInput, FormSelect, LoadingState, Notice, VisibleText } from '../../ui';
import { ProfileField, WorkflowField } from '../../threads/workflow/StartFields';
import { useStartChoices } from '../../threads/workflow/useStartChoices';
import ChoiceCards from './ChoiceCards';
import { usePressedTarget } from '../../../hooks/usePressedTarget';
import { takenChoice, targetRefusal, triggerRefusal, workflowRefusal } from './combinations';
import '../../threads/workflow/workflow.css';
import {
  clearAutomationDraft, draftOf, draftScope, emptyDraft, loadAutomationDraft, missingFields, saveAutomationDraft, type AutomationDraft,
} from './draft';
import ScheduleFields from './ScheduleFields';
import { IssueFields, RequestField } from './TargetFields';
import { useProjectDetail, useRepositoryPublic } from './useRepositoryFacts';
import { useSaveAutomation } from './useSaveAutomation';

interface AutomationFormProps {
  projectId: number;
  /** Null for a new one. */
  automation: AutomationView | null;
  /** The workflow the form was asked for with. */
  workflow?: string;
  onSaved: (saved: AutomationView) => void;
  onCancel: () => void;
  onOpenThread: (threadId: number) => void;
  onProjectSettings: (section: 'settings' | 'repositories') => void;
  onProfileSettings: () => void;
}

export default function AutomationForm(props: AutomationFormProps) {
  const { projectId, automation } = props;
  const { t } = useTranslation(['automations', 'workspace']);
  const ids = { name: useId(), workflow: useId(), profile: useId(), server: useId(), base: useId(), parallel: useId() };
  const scope = draftScope(automation?.id, projectId);
  const [draft, setDraft] = useState<AutomationDraft>(() => {
    const kept = loadAutomationDraft(scope);
    const base = kept ?? (automation ? draftOf(automation) : emptyDraft());
    return props.workflow ? { ...base, workflow: props.workflow } : base;
  });
  const change = (changed: Partial<AutomationDraft>) => {
    const next = { ...draft, ...changed };
    setDraft(next);
    saveAutomationDraft(scope, next);
  };
  const { workflows, profiles, rows, servers } = useStartChoices(projectId);
  const project = useProjectDetail(projectId);
  // Notices and times come in above the buttons: a tap is for what was pressed.
  const pressed = usePressedTarget();
  const { state, saving, save, reset } = useSaveAutomation(projectId, automation?.id, (saved) => {
    clearAutomationDraft(scope);
    props.onSaved(saved);
  });

  const chosen = workflows.data?.workflows.find((entry) => entry.workflow.name === draft.workflow)?.workflow;
  const problems = chosen ? automationRuleProblems(chosen, { trigger: draft.triggerKind, target: draft.targetKind }) : [];
  const usable = servers?.filter((server) => server.unusable === null) ?? [];
  const publicWithoutLabel = useRepositoryPublic(projectId, draft.targetKind === 'issues' && draft.labels.length === 0 ? draft.repositoryId : null) === true;
  const missing = missingFields(draft);
  const blocked = missing.length > 0 || problems.length > 0 || publicWithoutLabel;

  const reasonText = (code: AutomationRuleCode | null) => (code === null ? null : t(`refusal.${code}`));
  const reasonOf = (name: string) => {
    const entry = workflows.data?.workflows.find((candidate) => candidate.workflow.name === name)?.workflow;
    return entry ? reasonText(workflowRefusal(entry)) : null;
  };
  const chooseWorkflow = (name: string) => {
    const next: AutomationRuleWorkflow | undefined = workflows.data?.workflows.find((entry) => entry.workflow.name === name)?.workflow;
    const taken = next && takenChoice(next, { trigger: draft.triggerKind, target: draft.targetKind });
    change({ workflow: name, ...(taken && { triggerKind: taken.trigger, targetKind: taken.target }) });
  };
  const errors = state.kind === 'refused' ? state.fields : new Map<string, string>();
  const readError = workflows.error ?? profiles.error ?? rows.error ?? project.error;
  const retry = () => { workflows.refresh(); profiles.refresh(); rows.refresh(); project.refresh(); };
  /** The draft was written over settings that are not the current ones. */
  const stale = state.kind === 'conflict' ? state.current : automation && draft.rev !== automation.rev ? automation : null;
  const loadCurrent = () => {
    clearAutomationDraft(scope);
    setDraft(draftOf(stale!));
    reset();
  };

  if (!workflows.data || !profiles.data || !servers || !project.data) {
    return readError
      ? <Notice tone="danger" role="alert" sub={<VisibleText text={readError.error} />} action={<Button size="sm" onClick={retry}>{t('retry')}</Button>}>{t('form.loadFailed')}</Notice>
      : <LoadingState />;
  }

  return (
    <form className="automation-form" {...pressed} onSubmit={(event) => { event.preventDefault(); if (!blocked) save(draft); }}>
      {readError && <Notice tone="warning" role="alert" action={<Button type="button" size="sm" onClick={retry}>{t('retry')}</Button>}>{t('form.loadFailed')}</Notice>}
      {stale && (
        <Notice tone="warning" role="alert" action={<Button type="button" size="sm" onClick={loadCurrent}>{t('form.loadCurrent')}</Button>}>
          {t('form.changedElsewhere')}
        </Notice>
      )}
      {usable.length === 0 && (
        <Notice tone="warning" action={<Button type="button" size="sm" onClick={() => props.onProjectSettings('settings')}>{t('form.missing.openServers')}</Button>}>
          {t('form.missing.server')}
        </Notice>
      )}
      <FormField label={t('form.name')} htmlFor={ids.name} error={errors.get('name')} hint={automation ? t('form.nameKeepsTitle') : undefined}>
        <FormInput id={ids.name} value={draft.name} maxLength={100} onChange={(event) => change({ name: event.target.value })} />
      </FormField>
      <WorkflowField id={ids.workflow} list={workflows.data} value={chosen ? draft.workflow : ''} onChange={chooseWorkflow} reasonOf={reasonOf} error={errors.get('workflow')} />
      <ProfileField id={ids.profile} list={profiles.data} value={draft.profile} onChange={(profile) => change({ profile })} onSettings={props.onProfileSettings} />

      <ChoiceCards
        legend={t('form.target.label')}
        value={draft.targetKind}
        error={errors.get('target.kind')}
        onChange={(targetKind) => change({ targetKind })}
        options={(['fixed', 'issues'] as const).map((value) => ({
          value,
          label: t(`form.target.${value}`),
          reason: chosen ? reasonText(targetRefusal(chosen, { trigger: draft.triggerKind, target: value })) : null,
        }))}
      />
      {draft.targetKind === 'fixed'
        ? <RequestField draft={draft} onChange={change} errors={errors} />
        : (
          <IssueFields draft={draft} onChange={change} errors={errors} project={project.data}
            onPublicWithoutLabel={publicWithoutLabel} onProjectSettings={() => props.onProjectSettings('repositories')} />
        )}

      <ChoiceCards
        legend={t('form.trigger.label')}
        value={draft.triggerKind}
        error={errors.get('trigger.kind')}
        onChange={(triggerKind) => change({ triggerKind, ...(triggerKind === 'issue' && { targetKind: 'issues' as const }) })}
        options={(['schedule', 'issue'] as const).map((value) => ({
          value,
          label: t(`form.trigger.${value}`),
          reason: chosen ? reasonText(triggerRefusal(chosen, value)) : null,
        }))}
      />
      {draft.triggerKind === 'schedule' && <ScheduleFields draft={draft} onChange={change} />}
      {errors.get('trigger.timeZone') && <p className="automation-error" role="alert">{errors.get('trigger.timeZone')}</p>}

      <details className="automation-fold" open={errors.has('baseBranch') || undefined}>
        <summary>{t('form.place')}</summary>
        <div className="automation-fold-body">
          <FormField label={t('form.server')} htmlFor={ids.server}>
            <FormSelect id={ids.server} value={draft.serverName} onChange={(event) => change({ serverName: event.target.value })}>
              <option value="">{t('form.serverDefault')}</option>
              {servers.map((server) => (
                <option key={server.name} value={server.name} disabled={server.unusable !== null}>
                  {server.unusable === null ? server.name : t(`workspace:workflow.start.unusable.${server.unusable}`, { server: server.name })}
                </option>
              ))}
            </FormSelect>
          </FormField>
          {usable.length > 0 && (
            <FormField label={t('form.baseBranch')} htmlFor={ids.base} error={errors.get('baseBranch')}>
              <BranchInput id={ids.base} value={draft.baseBranch} onChange={(baseBranch) => change({ baseBranch })}
                serverName={draft.serverName || usable[0].name} projectId={projectId} placeholder={t('form.baseBranchDefault')} />
            </FormField>
          )}
          <FormField label={t('form.parallel')} htmlFor={ids.parallel}>
            <FormSelect id={ids.parallel} value={draft.maxParallel ?? ''} onChange={(event) => change({ maxParallel: Number(event.target.value) })}>
              {draft.maxParallel === null && <option value="">{t('form.parallelDefault')}</option>}
              {[1, 2, 3].map((count) => <option key={count} value={count}>{count}</option>)}
            </FormSelect>
          </FormField>
        </div>
      </details>

      {state.kind === 'refused' && (
        <Notice tone="danger" role="alert">
          <VisibleText text={state.fields.size > 0 ? t('form.refused') : state.message} />
        </Notice>
      )}
      {state.kind === 'unknown' && (
        <Notice tone="warning" role="alert">
          <p>{t(state.candidates === null ? 'form.unknown.unread' : state.candidates.length > 0 ? 'form.unknown.found' : 'form.unknown.notFound')}</p>
          {state.candidates?.map((candidate) => (
            <Button key={candidate.id} type="button" size="sm"
              onClick={() => { clearAutomationDraft(scope); props.onOpenThread(candidate.threadId); }}>
              <VisibleText text={t('form.unknown.open', { name: candidate.name, number: candidate.threadId })} />
            </Button>
          ))}
        </Notice>
      )}

      <div className="automation-actions">
        {automation?.enabled && <p className="automation-meta">{t('form.savingTurnsOff')}</p>}
        <p className="automation-meta" role="status">
          {missing.length > 0 ? t('form.stillMissing', { fields: missing.map((field) => t(`form.fieldName.${field}`)).join(t('form.separator')) }) : ''}
        </p>
        <div className="automation-buttons">
          <Button type="button" onClick={props.onCancel}>{t('form.cancel')}</Button>
          <Button type="submit" variant="primary" loading={saving} disabled={blocked}>{t(automation ? 'form.save' : 'form.create')}</Button>
        </div>
      </div>
    </form>
  );
}
