import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import type { WorkflowRunRequest } from '@azito/contract';
import { useConfirm } from '../../../hooks/useConfirm';
import { useToast } from '../../../hooks/useToast';
import { paths } from '../../../paths';
import BranchInput from '../../BranchInput';
import { trustFolder } from '../../chat/createSession';
import { sessionErrorText } from '../../chat/sessionErrors';
import FormField from '../../FormField';
import { panelDomId } from '../../frame/next/tabs/domIds';
import { focusWhenUsable } from '../../frame/next/tabs/focusWhenUsable';
import Modal from '../../Modal';
import { loadDraft, saveDraft } from '../../transcript/transcriptDrafts';
import { Button, FormSelect, FormTextarea, LoadingState, Notice, VisibleText } from '../../ui';
import { threadTabScope } from '../domIds';
import type { PlusPickerProps } from '../plusItems';
import { problemText } from './problemText';
import StepPreviewList, { ProblemText } from './StepPreviewList';
import { useStartChoices, type ExecutionProfileList, type ServerChoice, type WorkflowList } from './useStartChoices';
import { useWorkflowPreview } from './useWorkflowPreview';
import { useWorkflowStart, type StartBody, type StartOutcome } from './useWorkflowStart';
import { workflowDraftKey } from './workflowKey';
import WorkspaceChoice, { type WorkspaceMode } from './WorkspaceChoice';
import './workflow.css';

/** Said beside the button instead of in the list: they are what is still to be filled in. */
const TO_BE_CHOSEN: ReadonlySet<string> = new Set(['request_required', 'workspace_required']);
const REQUEST_MAX = 100_000;

/** The one that was chosen, or the only one there is. */
const chosenOf = (chosen: string, all: readonly string[]): string => (all.includes(chosen) ? chosen : all.length === 1 ? all[0] : '');

/** Starts a workflow run on a thread: what is shown here is what is run. */
export default function WorkflowStartDialog(props: PlusPickerProps) {
  const { t } = useTranslation('workspace');
  const { thread, onClose } = props;
  if (thread.projectId === null) {
    return (
      <Modal title={t('workflow.start.title')} open onClose={onClose} maxWidth={440}>
        <Notice tone="info">{t('workflow.problem.project_required')}</Notice>
      </Modal>
    );
  }
  return <StartDialog {...props} projectId={thread.projectId} />;
}

function StartDialog({ thread, open, place, onClose, projectId }: PlusPickerProps & { projectId: number }) {
  const { t } = useTranslation(['workspace', 'chat']);
  const confirm = useConfirm();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const { workflows, profiles, rows, servers } = useStartChoices(projectId);
  const start = useWorkflowStart(thread.id);
  const draftKey = workflowDraftKey(thread.id);
  const [request, setRequest] = useState(() => loadDraft(draftKey));
  const [workflow, setWorkflow] = useState('');
  const [profile, setProfile] = useState('');
  const [server, setServer] = useState('');
  const [baseBranch, setBaseBranch] = useState('');
  const [workBranch, setWorkBranch] = useState('');
  const [mode, setMode] = useState<WorkspaceMode>();
  const [notice, setNotice] = useState<{ changed: true } | { changed: false; text: string } | null>(null);
  const [hasPrevious, setHasPrevious] = useState<boolean>();
  const ids = { workflow: useId(), request: useId(), profile: useId(), server: useId(), base: useId(), work: useId() };
  const shown = useRef(true);
  const close = () => {
    shown.current = false;
    onClose();
  };

  const workflowName = chosenOf(workflow, workflows.data?.workflows.map((entry) => entry.workflow.name) ?? []);
  const profileName = chosenOf(profile, profiles.data?.map((entry) => entry.name) ?? []);
  const usable = servers?.filter((entry) => entry.unusable === null) ?? [];
  const serverName = usable.some((entry) => entry.name === server) ? server : usable[0]?.name ?? '';
  // Without an earlier worktree there is nothing to choose.
  const workspace = hasPrevious === false ? 'new' : mode;
  const text = request.trim();
  const body: WorkflowRunRequest | null = workflowName === '' || profileName === '' || serverName === '' ? null : {
    workflow: workflowName,
    defaultProfile: profileName,
    serverName,
    ...(workspace && { workspace }),
    ...(baseBranch.trim() !== '' && { baseBranch: baseBranch.trim() }),
    ...(workspace === 'new' && workBranch.trim() !== '' && { workBranch: workBranch.trim() }),
    ...(text !== '' && { request: text }),
  };
  const { preview, current, error, refresh, replace } = useWorkflowPreview(thread.id, body);
  if (preview && hasPrevious !== (preview.previousWorktree !== null)) setHasPrevious(preview.previousWorktree !== null);

  const after = (outcome: StartOutcome) => {
    if (outcome.kind === 'started') {
      const data = { threadId: thread.id, runId: outcome.runId };
      const focus = shown.current;
      close();
      open('workflow', data, null, place);
      if (focus) focusWhenUsable(() => document.getElementById(panelDomId(threadTabScope(thread.id), `workflow:${thread.id}`)));
    } else if (outcome.kind === 'changed') {
      replace(outcome.preview);
      setNotice({ changed: true });
    } else if (outcome.kind === 'refused') {
      const { code, error: said } = outcome.refusal;
      setNotice({ changed: false, text: problemText(t, code) ?? said });
      refresh();
    }
  };
  const submit = () => {
    if (!body || !current || !preview?.fingerprint || start.sending) return;
    setNotice(null);
    void start.send({ ...body, fingerprint: preview.fingerprint } as StartBody).then(after);
  };

  const trust = async (path: string) => {
    const ok = await confirm({ title: t('chat:trust.title'), message: t('chat:trust.message', { path }), confirmLabel: t('chat:trust.confirm') });
    if (!ok) return;
    try {
      const refused = await trustFolder(projectId, serverName, path);
      if (refused) showToast(sessionErrorText(t as unknown as Parameters<typeof sessionErrorText>[0], refused), { error: true });
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { error: true });
    }
    refresh();
  };

  const general = preview?.problems.filter((problem) => problem.stepId === null && !TO_BE_CHOSEN.has(problem.code)) ?? [];
  const missing = !body ? 'choose'
    : preview?.problems.some((problem) => problem.code === 'workspace_required') ? 'workspace'
      : text === '' ? 'request' : null;
  const readError = workflows.error ?? profiles.error ?? rows.error;
  const retry = () => { workflows.refresh(); profiles.refresh(); rows.refresh(); };

  return (
    <Modal
      title={t('workflow.start.title')}
      open
      onClose={close}
      maxWidth={640}
      actions={(
        <Button variant="primary" onClick={submit} loading={start.sending} disabled={!current || !preview?.fingerprint}>
          {t(start.sending ? 'workflow.start.sending' : 'workflow.start.submit')}
        </Button>
      )}
    >
      <div className="workflow-form">
        {start.unanswered && (
          <Notice
            tone="warning"
            role="alert"
            action={(
              <span className="workflow-actions">
                <Button size="sm" onClick={() => void start.resend().then(after)}>{t('workflow.start.resend')}</Button>
                <Button size="sm" variant="ghost" onClick={start.forget}>{t('workflow.start.forget')}</Button>
              </span>
            )}
          >
            {t('workflow.start.unanswered')}
          </Notice>
        )}
        {notice && (
          <Notice tone="warning" role="alert">{notice.changed ? t('workflow.start.changed') : <VisibleText text={notice.text} />}</Notice>
        )}
        {readError && (
          <Notice tone="danger" role="alert" sub={readError.error} action={<Button size="sm" onClick={retry}>{t('workflow.retry')}</Button>}>
            {t('workflow.loadFailed')}
          </Notice>
        )}
        {(!workflows.data || !profiles.data || !servers) && !readError && <LoadingState />}
        {workflows.data && <WorkflowField id={ids.workflow} list={workflows.data} value={workflowName} onChange={setWorkflow} />}
        <FormField label={t('workflow.start.request')} htmlFor={ids.request}>
          <FormTextarea
            id={ids.request}
            rows={5}
            maxLength={REQUEST_MAX}
            value={request}
            onChange={(event) => {
              setRequest(event.target.value);
              saveDraft(draftKey, event.target.value);
            }}
            onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) submit(); }}
          />
        </FormField>
        <div className="workflow-fields">
          {profiles.data && (
            <ProfileField id={ids.profile} list={profiles.data} value={profileName} onChange={setProfile}
              onSettings={() => { close(); navigate(paths.settings('execution-profiles')); }}
            />
          )}
          {servers && <ServerField id={ids.server} servers={servers} value={serverName} onChange={setServer} />}
          {serverName !== '' && (
            <FormField label={t('workflow.start.baseBranch')} htmlFor={ids.base}>
              <BranchInput id={ids.base} value={baseBranch} onChange={setBaseBranch} serverName={serverName} projectId={projectId}
                placeholder={preview?.target.baseBranch ?? ''} />
            </FormField>
          )}
          {serverName !== '' && workspace === 'new' && (
            <FormField label={t('workflow.start.workBranch')} htmlFor={ids.work}>
              <BranchInput id={ids.work} value={workBranch} onChange={setWorkBranch} serverName={serverName} projectId={projectId}
                placeholder={t('workflow.start.workBranchAuto')} />
            </FormField>
          )}
        </div>
        {preview?.previousWorktree && (
          <WorkspaceChoice
            previous={preview.previousWorktree}
            uncommittedFiles={current ? preview.target.continues?.uncommittedFiles ?? null : null}
            value={mode}
            onChange={setMode}
          />
        )}
        {error && (
          <Notice tone="danger" role="alert" sub={error.error} action={<Button size="sm" onClick={refresh}>{t('workflow.retry')}</Button>}>
            {t('workflow.start.previewFailed')}
          </Notice>
        )}
        {body && !preview && !error && <LoadingState />}
        {preview && (
          <div className="workflow-preview" aria-busy={!current || undefined}>
            {general.length > 0 && (
              <Notice tone="danger" role="alert">
                <ul className="workflow-problems">
                  {general.map((problem, index) => (
                    <li key={index}>
                      <ProblemText problem={problem} />
                      {problem.code === 'trust_required' && problem.path !== undefined && (
                        <Button size="sm" onClick={() => void trust(problem.path!)}>{t('workflow.start.trust')}</Button>
                      )}
                    </li>
                  ))}
                </ul>
              </Notice>
            )}
            <StepPreviewList steps={preview.steps} problems={preview.problems} />
            {preview.externalText && (
              <Notice tone="warning">
                <p className="workflow-external-label">{t('workflow.start.external')}</p>
                <div className="workflow-external">
                  <p><VisibleText text={preview.externalText.title} /></p>
                  <p><VisibleText text={preview.externalText.description} /></p>
                </div>
              </Notice>
            )}
          </div>
        )}
        <p className="workflow-meta" role="status">
          {missing ? t(`workflow.start.missing.${missing}`) : !current && !error ? t('workflow.start.checking') : ''}
        </p>
      </div>
    </Modal>
  );
}

function WorkflowField({ id, list, value, onChange }: { id: string; list: WorkflowList; value: string; onChange: (name: string) => void }) {
  const { t } = useTranslation('workspace');
  const loaded = new Set(list.workflows.map((entry) => entry.workflow.name));
  const broken = list.problems.filter((problem) => problem.name === null || !loaded.has(problem.name));
  const description = list.workflows.find((entry) => entry.workflow.name === value)?.workflow.description;
  return (
    <FormField label={t('workflow.start.workflow')} htmlFor={id}>
      {list.workflows.length === 0 && <Notice tone="info">{t('workflow.start.noWorkflows')}</Notice>}
      {(list.workflows.length > 0 || broken.length > 0) && (
        <FormSelect id={id} value={value} onChange={(event) => onChange(event.target.value)}>
          <option value="" disabled>{t('workflow.start.chooseWorkflow')}</option>
          {list.workflows.map(({ workflow }) => <option key={workflow.name} value={workflow.name}>{workflow.label}</option>)}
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

function ProfileField({ id, list, value, onChange, onSettings }: {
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

function ServerField({ id, servers, value, onChange }: { id: string; servers: ServerChoice[]; value: string; onChange: (name: string) => void }) {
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
