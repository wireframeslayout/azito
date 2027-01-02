import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { automationRuleProblems, type AutomationRuleCode, type AutomationRuleWorkflow } from '@azito/shared';
import type { AutomationView } from '@azito/contract';
import { useConfirm } from '../../../hooks/useConfirm';
import BranchInput from '../../BranchInput';
import FormField from '../../FormField';
import { Button, FormInput, FormSelect, LoadingState, Notice, VisibleText } from '../../ui';
import { ProfileField, WorkflowField } from '../../threads/workflow/StartFields';
import { useStartChoices } from '../../threads/workflow/useStartChoices';
import { refusalText } from '../refusalText';
import ChoiceCards from './ChoiceCards';
import { usePressedTarget } from '../../../hooks/usePressedTarget';
import { takenChoice, targetRefusal, triggerRefusal, workflowRefusal } from './combinations';
import '../../threads/workflow/workflow.css';
import {
  clearAutomationDraft, draftOf, draftScope, emptyDraft, isSameText, loadAutomationDraft, missingFields, saveAutomationDraft, type AutomationDraft,
} from './draft';
import ScheduleFields from './ScheduleFields';
import { IssueFields, RequestField } from './TargetFields';
import { useProjectDetail, useRepositoryPublic } from './useRepositoryFacts';
import { useSaveAutomation } from './useSaveAutomation';

interface AutomationFormProps {
  projectId: number;
  /** Null for a new one. */
  automation: AutomationView | null;
  /** The workflow the form is asked for with: chosen once, then `onWorkflowTaken`. */
  workflow?: string;
  onWorkflowTaken: () => void;
  onSaved: (saved: AutomationView) => void;
  /** A new one was made while more was being written: the form goes on as the one of what was made. */
  onMadeWithMore: (saved: AutomationView) => void;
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
    return kept ?? (automation ? draftOf(automation) : emptyDraft());
  });
  /** What is written now, for the answer to a save to be held against. */
  const latest = useRef(draft);
  latest.current = draft;
  const change = (changed: Partial<AutomationDraft>) => {
    const next = { ...latest.current, ...changed };
    latest.current = next;
    setDraft(next);
    saveAutomationDraft(scope, next);
  };
  /** A later state of it than the one the form was given: of a save or of a conflict. */
  const [known, setKnown] = useState<AutomationView | null>(null);
  const current = known && (!automation || known.rev > automation.rev) ? known : automation;
  const { workflows, profiles, rows, servers } = useStartChoices(projectId);
  const project = useProjectDetail(projectId);
  const confirm = useConfirm();
  // Notices and times come in above the buttons: a tap is for what was pressed.
  const pressed = usePressedTarget();
  const { state, saving, save, reset } = useSaveAutomation(projectId, current?.id, (saved, sent) => {
    if (isSameText(latest.current, sent)) {
      clearAutomationDraft(scope);
      props.onSaved(saved);
      return;
    }
    // More was written meanwhile: it is kept, over what has been saved.
    const rest = { ...latest.current, rev: saved.rev, maxParallel: latest.current.maxParallel ?? saved.maxParallel, afterSave: true };
    if (current) {
      latest.current = rest;
      setDraft(rest);
      setKnown(saved);
      saveAutomationDraft(scope, rest);
      return;
    }
    clearAutomationDraft(scope);
    saveAutomationDraft(draftScope(saved.id, projectId), rest);
    props.onMadeWithMore(saved);
  });

  const chosen = workflows.data?.workflows.find((entry) => entry.workflow.name === draft.workflow)?.workflow;
  const problems = chosen ? automationRuleProblems(chosen, { trigger: draft.triggerKind, target: draft.targetKind }) : [];
  const usable = servers?.filter((server) => server.unusable === null) ?? [];
  const visibility = useRepositoryPublic(projectId, draft.targetKind === 'issues' && draft.labels.length === 0 ? draft.repositoryId : null);
  const publicWithoutLabel = visibility === true;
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
  useEffect(() => {
    if (props.workflow === undefined || !workflows.data) return;
    chooseWorkflow(props.workflow);
    props.onWorkflowTaken();
  }, [props.workflow, workflows.data]);
  const errors = new Map<string, string>();
  if (state.kind === 'refused') {
    for (const { field, code, message, value } of state.fields) {
      errors.set(field, [errors.get(field), refusalText(t as unknown as TFunction<'automations'>, code, message, value)].filter(Boolean).join(' / '));
    }
  }
  const readError = workflows.error ?? profiles.error ?? rows.error ?? project.error;
  const retry = () => { workflows.refresh(); profiles.refresh(); rows.refresh(); project.refresh(); };
  /** The draft was written over settings that are not the current ones. */
  const stale = state.kind === 'conflict' ? state.current : current && draft.rev !== current.rev ? current : null;
  const cancel = async () => {
    // Only a change of what is there is something to lose: a new one keeps its draft.
    if (current && !isSameText(latest.current, draftOf(current))
      && !await confirm({ title: t('form.discardTitle'), message: t('form.discardMessage'), confirmLabel: t('form.discard'), danger: true })) return;
    props.onCancel();
  };
  const loadCurrent = () => {
    clearAutomationDraft(scope);
    setKnown(stale);
    setDraft(draftOf(stale!));
    reset();
  };

  if (!workflows.data || !profiles.data || !servers || !project.data) {
    return readError
      ? <Notice tone="danger" role="alert" sub={readError.code && <VisibleText text={readError.error} />} action={<Button size="sm" onClick={retry}>{t('retry')}</Button>}>{t('form.loadFailed')}</Notice>
      : <LoadingState />;
  }

  return (
    <form className="automation-form" {...pressed} onSubmit={(event) => { event.preventDefault(); if (!blocked) { const sent = { ...draft, afterSave: undefined }; change({ afterSave: undefined }); save(sent); } }}>
      {readError && <Notice tone="warning" role="alert" action={<Button type="button" size="sm" onClick={retry}>{t('retry')}</Button>}>{t('form.loadFailed')}</Notice>}
      {stale && (
        <Notice tone="warning" role="alert" action={<Button type="button" size="sm" onClick={loadCurrent}>{t('form.loadCurrent')}</Button>}>
          {t('form.changedElsewhere')}
        </Notice>
      )}
      {usable.length === 0 && (
        <Notice tone="warning" action={<Button type="button" size="sm" onClick={() => props.onProjectSettings('settings')}>{t('form.missing.openServers')}</Button>}>
          {servers.length === 0 ? t('form.missing.server') : (
            <>
              {t('form.missing.unusableServers')}
              {servers.map((server) => (
                <span key={server.name} className="automation-missing-server">
                  <VisibleText text={t(`workspace:workflow.start.unusable.${server.unusable!}`, { server: server.name })} />
                </span>
              ))}
              {t('workspace:workflow.start.hubOnly')}
            </>
          )}
        </Notice>
      )}
      {draft.afterSave && <Notice tone="info">{t('form.changedAfterSave')}</Notice>}
      <FormField label={t('form.name')} htmlFor={ids.name} error={errors.get('name')} hint={current ? t('form.nameKeepsTitle') : undefined}>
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
            visibility={visibility} onProjectSettings={() => props.onProjectSettings('repositories')} />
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
          <VisibleText text={state.fields.length > 0 ? t('form.refused') : refusalText(t as unknown as TFunction<'automations'>, state.code, state.message)} />
        </Notice>
      )}
      {(state.kind === 'unsaved' || state.kind === 'unread') && <Notice tone="warning" role="alert">{t(`form.${state.kind}`)}</Notice>}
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
        {current?.enabled && <p className="automation-meta">{t('form.savingTurnsOff')}</p>}
        <p className="automation-meta" role="status">
          {missing.length > 0 ? t('form.stillMissing', { fields: missing.map((field) => t(`form.fieldName.${field}`)).join(t('form.separator')) }) : ''}
        </p>
        <div className="automation-buttons">
          <Button type="button" onClick={() => void cancel()}>{t('form.cancel')}</Button>
          <Button type="submit" variant="primary" loading={saving} disabled={blocked}>{t(current ? 'form.save' : 'form.create')}</Button>
        </div>
      </div>
    </form>
  );
}
