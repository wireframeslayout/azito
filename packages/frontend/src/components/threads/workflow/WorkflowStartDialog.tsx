import { useEffect, useId, useRef, useState, type RefCallback } from 'react';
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
import { useOpenThread } from '../../frame/next/useOpenThread';
import { focusWhenUsable } from '../../frame/next/tabs/focusWhenUsable';
import Modal from '../../Modal';
import { loadDraft, saveDraft } from '../../transcript/transcriptDrafts';
import { Button, FormTextarea, LoadingState, Notice, VisibleText } from '../../ui';
import { threadTabScope } from '../domIds';
import type { PlusPickerProps } from '../plusItems';
import BatchSummary, { prOf } from './batchStart/BatchSummary';
import BatchTargets from './batchStart/BatchTargets';
import { isToBeRead, outsideKey, useBatchTarget } from './batchStart/useBatchTarget';
import ExternalTextCheck from './ExternalTextCheck';
import PendingStartView from './PendingStartView';
import PrTarget from './PrTarget';
import { prOutlook } from './prOutlook';
import PushNotices from './PushNotices';
import { problemText } from './problemText';
import StepPreviewList, { ProblemText } from './StepPreviewList';
import { ProfileField, ServerField, WorkflowField } from './StartFields';
import { useChangedPreview } from './useChangedPreview';
import { useStartChoices } from './useStartChoices';
import { useWorkflowPreview } from './useWorkflowPreview';
import { useWorkflowStart, type StartBody, type StartOutcome } from './useWorkflowStart';
import { workflowDraftKey } from './workflowKey';
import WorkspaceChoice, { type WorkspaceMode } from './WorkspaceChoice';
import { loadWorkflowSkipPrDraft, saveWorkflowSkipPrDraft } from './workflowSkipPrDraft';
import './workflow.css';

/** Said beside the button instead of in the list: they are what is still to be filled in. */
const TO_BE_CHOSEN: ReadonlySet<string> = new Set(['request_required', 'workspace_required', 'items_required']);
const REQUEST_MAX = 100_000;

/** The one that was chosen, or the only one of `only`: those it makes sense to begin with, of all there are. */
const chosenOf = (chosen: string, all: readonly string[], only: readonly string[] = all): string => (
  all.includes(chosen) ? chosen : only.length === 1 ? only[0] : ''
);

/** Whether all of the element is within the dialog and the window. */
function isSeen(element: HTMLElement): boolean {
  const own = element.getBoundingClientRect();
  const panel = element.closest('.overlay-panel')!.getBoundingClientRect();
  return own.top >= Math.max(0, panel.top) && own.bottom <= Math.min(window.innerHeight, panel.bottom);
}

type WorkflowStartDialogProps = PlusPickerProps & {
  /** What is chosen as it opens, for going on from a run. Of the request and the profile, what that run was started with. */
  initial?: {
    workflow: string; workspace: WorkspaceMode; request?: string; profile?: string;
    items?: ReadonlyArray<{ threadId: number; after: number[] }>;
  };
};

/** Starts a workflow run on a thread: what is shown here is what is run. */
export default function WorkflowStartDialog(props: WorkflowStartDialogProps) {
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

function StartDialog({ thread, open, place, onClose, initial, projectId }: WorkflowStartDialogProps & { projectId: number }) {
  const { t } = useTranslation(['workspace', 'chat']);
  const confirm = useConfirm();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const { workflows, profiles, rows, servers } = useStartChoices(projectId);
  const start = useWorkflowStart(thread.id);
  const draftKey = workflowDraftKey(thread.id);
  const [draftAtOpen] = useState(() => loadDraft(draftKey));
  const [request, setRequest] = useState(() => draftAtOpen || initial?.request || '');
  const [skipPrChoice, setSkipPrChoice] = useState<boolean | null>(() => loadWorkflowSkipPrDraft(thread.id));
  const [skipPrDefault, setSkipPrDefault] = useState<{ workspace: WorkspaceMode; value: boolean } | null>(null);
  const [workflow, setWorkflow] = useState(initial ? initial.workflow : '');
  const [profile, setProfile] = useState(initial?.profile ?? '');
  const [server, setServer] = useState('');
  const [baseBranch, setBaseBranch] = useState('');
  const [workBranch, setWorkBranch] = useState('');
  const [mode, setMode] = useState<WorkspaceMode | undefined>(initial?.workspace);
  const [notice, setNotice] = useState<string | null>(null);
  const [hasPrevious, setHasPrevious] = useState<boolean>();
  /** The outside text the person has said they read, as it was. */
  const [readExternal, setReadExternal] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [abandoning, setAbandoning] = useState(false);
  const submitButton = useRef<HTMLSpanElement>(null);
  const stepList = useRef<HTMLDivElement>(null);
  const externalHead = useRef<HTMLParagraphElement>(null);
  const changeNotice = useRef<HTMLDivElement>(null);
  const ids = { workflow: useId(), request: useId(), profile: useId(), server: useId(), base: useId(), work: useId() };
  const shown = useRef(true);
  const close = () => {
    shown.current = false;
    onClose();
  };

  // What only other workflows run cannot be started by itself.
  const offered = workflows.data && { ...workflows.data, workflows: workflows.data.workflows.filter((entry) => entry.workflow.standalone) };
  // What a thread is started with is of one thread's work: a workflow of several sub-threads is there to be chosen.
  const names = offered?.workflows.map((entry) => entry.workflow.name) ?? [];
  const ofOne = offered?.workflows.filter((entry) => !entry.workflow.target?.many).map((entry) => entry.workflow.name) ?? [];
  const workflowName = chosenOf(workflow, names, ofOne);
  const many = offered?.workflows.find((entry) => entry.workflow.name === workflowName)?.workflow.target?.many === true;
  // There is one level of sub-threads only.
  const nested = many && thread.parentId !== null;
  const batch = useBatchTarget(thread.id, many && !nested, initial?.items);
  const openThread = useOpenThread();
  const externalHeads = useRef(new Map<number, HTMLParagraphElement>());
  const profileNames = profiles.data?.map((entry) => entry.name) ?? [];
  // Where the profile of the run before is gone, the person is asked, also where only one is left.
  const goneProfile = initial?.profile !== undefined && profiles.data && !profileNames.includes(initial.profile) ? initial.profile : null;
  const profileName = chosenOf(profile, profileNames, goneProfile === null ? profileNames : []);
  // Which request was put in, where there was one of the run before to put.
  const filled = initial?.request === undefined ? null
    : draftAtOpen !== '' && draftAtOpen !== initial.request ? 'draft'
      : request === initial.request ? 'previous' : null;
  const usable = servers?.filter((entry) => entry.unusable === null) ?? [];
  const serverName = usable.some((entry) => entry.name === server) ? server : usable[0]?.name ?? '';
  // Without an earlier worktree there is nothing to choose.
  const workspace = hasPrevious === false ? 'new' : mode;
  const text = request.trim();
  // A default belongs to a start mode. `body` is a resolved copy for this start only.
  const skipPr = skipPrChoice ?? (skipPrDefault && skipPrDefault.workspace === workspace ? skipPrDefault.value : undefined);
  const unready = workflowName === '' || profileName === '' || serverName === '' || (many && batch.body === null);
  const body: WorkflowRunRequest | null = unready ? null : {
    workflow: workflowName,
    defaultProfile: profileName,
    serverName,
    ...(workspace && { workspace }),
    ...(skipPr !== undefined && { skipPr }),
    ...(baseBranch.trim() !== '' && { baseBranch: baseBranch.trim() }),
    ...(workspace === 'new' && workBranch.trim() !== '' && { workBranch: workBranch.trim() }),
    ...(text !== '' && { request: text }),
    ...(many && batch.body),
  };
  const { preview, current, error, refresh, replace } = useWorkflowPreview(thread.id, body, batch.rewritten);
  useEffect(() => {
    if (skipPrChoice !== null || !preview || !workspace) return;
    const value = workspace === 'continue' ? preview.previousWorktree?.skipPr ?? preview.target.taskSkipPr : preview.target.taskSkipPr;
    setSkipPrDefault((current) => current?.workspace === workspace && current.value === value ? current : { workspace, value });
  }, [skipPrChoice, preview, workspace]);
  if (preview && hasPrevious !== (preview.previousWorktree !== null)) setHasPrevious(preview.previousWorktree !== null);
  // What was read of another workflow says nothing of the sub-threads of this one.
  const batchPreview = many && preview?.workflow?.name === workflowName && preview.batch ? { ...preview, batch: preview.batch } : null;
  const follow = batch.follow;
  const readBatch = current ? batchPreview?.batch : undefined;
  useEffect(() => {
    if (readBatch) follow(readBatch);
  }, [readBatch, follow]);

  const { change, refused, seen } = useChangedPreview(body, preview, current, many ? {
    // The requests of the batch before are where the unwritten ones come from.
    chosen: JSON.stringify([batch.selection.items.map(({ threadId, after, previous }) => [threadId, after, previous]),
      batch.selection.maxParallel, batch.previous]),
    written: JSON.stringify(batch.selection.items.map((item) => item.request)),
  } : undefined);
  const changed = change !== null;
  const textChanged = many && batch.unseenTexts.size > 0;
  const listed = preview !== null;
  // The first sub-thread or step that is marked, or what says what happened where none is.
  const toChange = () => (stepList.current?.closest('.workflow-form')?.querySelector<HTMLElement>('[data-marked]')
    ?? changeNotice.current)?.focus();
  // The person is taken to what has changed, but not out of what they are writing.
  useEffect(() => {
    const writing = many && document.activeElement?.matches('textarea');
    if ((changed || textChanged) && listed && !writing) toChange();
  }, [changed, textChanged, listed]);

  const external = preview?.externalText ? JSON.stringify(preview.externalText) : null;
  // A text that changed has not been read, also should it change back.
  if (external !== null && readExternal !== null && readExternal !== external) setReadExternal(null);
  const chosenItems = new Set(batch.selection.items.map((item) => item.threadId));
  // The preview may be of a choice made before: only what is chosen now has a card to be taken to.
  const unreadItems = batchPreview?.batch.items.filter((item) => (
    chosenItems.has(item.threadId) && isToBeRead(item) && batch.read.get(item.threadId) !== outsideKey(item)
  )) ?? [];
  const unreadOwn = external !== null && readExternal !== external;
  const unread = unreadOwn || unreadItems.length > 0;
  const toUnread = () => (unreadOwn ? externalHead.current : externalHeads.current.get(unreadItems[0].threadId))!.focus();
  const headRef = (id: number): RefCallback<HTMLParagraphElement> => (element) => {
    if (element) externalHeads.current.set(id, element);
    else externalHeads.current.delete(id);
  };
  const startable = current && !!preview?.fingerprint && !unread && !changed && !textChanged;
  // A change of outside texts alone has been looked at once they are read.
  const changeRead = current && change?.onlyTexts === true && change.items.size > 0 && [...change.items].every((id) => (
    batchPreview?.batch.items.some((item) => item.threadId === id && isToBeRead(item) && batch.read.get(id) === outsideKey(item))
  ));
  useEffect(() => {
    if (changeRead) seen();
  }, [changeRead, seen]);

  const openRun = (runId: number) => {
    const focus = shown.current;
    close();
    open('workflow', { threadId: thread.id, runId }, null, place);
    if (focus) focusWhenUsable(() => document.getElementById(panelDomId(threadTabScope(thread.id), `workflow:${thread.id}`)));
  };
  const after = (sent: StartBody, outcome: StartOutcome) => {
    if (outcome.kind === 'started') {
      saveWorkflowSkipPrDraft(thread.id, null);
      openRun(outcome.runId);
    } else if (outcome.kind === 'changed') {
      const { fingerprint, ...request } = sent;
      refused(preview?.fingerprint === fingerprint ? preview : null);
      replace(request, outcome.preview);
    } else if (outcome.kind === 'refused') {
      const { code, error: said } = outcome.refusal;
      setNotice(problemText(t, code) ?? said);
      refresh();
    }
  };
  /** Puts what was sent back into the fields, so that what they show is what the answer is about. */
  const restore = (sent: StartBody) => {
    setWorkflow(sent.workflow);
    setProfile(sent.defaultProfile);
    setServer(sent.serverName ?? '');
    setBaseBranch(sent.baseBranch ?? '');
    setWorkBranch(sent.workBranch ?? '');
    setMode(sent.workspace);
    // What has been written since it was sent stays.
    const written = loadDraft(draftKey);
    if (written === '' || written.trim() === sent.request) {
      setRequest(sent.request);
      saveDraft(draftKey, sent.request);
    } else {
      setRequest(written);
    }
  };
  const submit = () => {
    if (!body || !startable || start.sending || start.pending) return;
    const sent = { ...body, fingerprint: preview.fingerprint } as StartBody;
    setNotice(null);
    setSubmitting(true);
    void start.send(sent, (late) => after(sent, late)).then((outcome) => {
      setSubmitting(false);
      after(sent, outcome);
    });
  };
  const resend = () => {
    const sent = start.pending!.body;
    setNotice(null);
    const answered = (outcome: StartOutcome) => {
      if (outcome.kind === 'changed' || outcome.kind === 'refused') restore(sent);
      after(sent, outcome);
    };
    void start.resend(answered).then(answered);
  };
  const abandon = async () => {
    const sent = start.pending!.body;
    setNotice(null);
    setAbandoning(true);
    const outcome = await start.abandon();
    setAbandoning(false);
    if (outcome.kind === 'started') openRun(outcome.runId);
    else if (outcome.kind === 'unknown') setNotice(t('workflow.start.abandonFailed', { reason: outcome.reason }));
    else restore(sent);
  };
  // The keyboard starts only a button that is seen; otherwise it is taken to what would run.
  const submitByKey = () => {
    if (current && unread) toUnread();
    else if (current && (changed || textChanged)) toChange();
    else if (!startable) return;
    else if (isSeen(submitButton.current!)) submit();
    else stepList.current?.focus();
  };
  const lookedAt = () => {
    seen();
    // The button that was pressed goes away with the notice.
    requestAnimationFrame(() => submitButton.current?.querySelector('button')?.focus());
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

  // A hub of before says nothing of pushing: a PR is spoken of as it was.
  const outlook = preview ? prOutlook(preview, preview.pushes ?? true) : null;
  const stepIds = new Set(preview?.steps.map((step) => step.id));
  // A sub-thread's own reasons are said on its card; a step of a workflow that is run for each is not in the list below.
  const general = preview?.problems.filter((problem) => (problem.threadId === undefined
    ? (problem.stepId === null || !stepIds.has(problem.stepId)) && !TO_BE_CHOSEN.has(problem.code)
    : !chosenItems.has(problem.threadId) || problem.code === 'previous_batch_unsettled')) ?? [];
  // Nothing is to be chosen where no batch can be had; what keeps the sub-threads from being read is said with them.
  const noBatch = nested || (many && batch.error !== null);
  const stillToChoose = workflowName === '' || profileName === '' || serverName === '';
  const missing = noBatch ? null
    : many && batch.tooLong ? 'tooLong'
      : !body ? (stillToChoose ? 'choose' : null)
        : preview?.problems.some((problem) => problem.code === 'workspace_required') ? 'workspace'
          : text === '' ? 'request'
            : many && batch.selection.items.length === 0 ? 'items' : null;
  const openSubthread = (id: number, title: string) => {
    close();
    openThread({ threadId: id, title, focus: true });
  };
  /** What keeps a batch from being started and has to be put right where it is said. */
  const problemCount = preview?.problems.filter((problem) => problem.threadId !== undefined || !TO_BE_CHOSEN.has(problem.code)).length ?? 0;
  const toFix = !many || !current ? 0 : batch.unseenTexts.size + problemCount;
  const toFirstFix = () => stepList.current?.closest('.workflow-form')?.querySelector<HTMLElement>('[data-problem], [data-marked]')?.focus();
  // A batch's own request goes to what comes after it, not to the sub-threads. The hub asks for one also where nothing does.
  const requestLabel = !many ? t('workflow.start.request')
    : t(batchPreview && batchPreview.steps.every((step) => step.kind === 'threads')
      ? 'workflow.batchStart.ownRequest' : 'workflow.batchStart.laterRequest');
  const titleOf = (id: number) => batch.candidates?.find((each) => each.threadId === id)?.title ?? `#${id}`;
  const readError = workflows.error ?? profiles.error ?? rows.error;
  const retry = () => { workflows.refresh(); profiles.refresh(); rows.refresh(); };


  // A send of this dialog keeps the form, which cannot be changed while it goes; any other stands in its place.
  if (start.pending && !submitting) {
    const sent = start.pending.body;
    return (
      <Modal
        title={t('workflow.start.title')}
        open
        onClose={close}
        maxWidth={640}
        hideCancel
        actions={(
          <>
            <Button onClick={() => void abandon()} loading={abandoning} disabled={start.sending}>{t('workflow.start.abandon')}</Button>
            <Button variant="primary" onClick={resend} loading={start.sending} disabled={abandoning}>{t('workflow.start.resend')}</Button>
          </>
        )}
      >
        {notice && <Notice tone="warning" role="alert"><VisibleText text={notice} /></Notice>}
        <PendingStartView
          pending={start.pending}
          sending={start.sending}
          workflowLabel={workflows.data?.workflows.find((entry) => entry.workflow.name === sent.workflow)?.workflow.label ?? sent.workflow}
          profileLabel={profiles.data?.find((entry) => entry.name === sent.defaultProfile)?.label ?? sent.defaultProfile}
        />
      </Modal>
    );
  }

  return (
    <Modal
      title={t('workflow.start.title')}
      open
      onClose={close}
      maxWidth={640}
      actions={(
        <span ref={submitButton}>
          <Button variant="primary" onClick={submit} loading={start.sending} disabled={!startable}>
            {t(start.sending ? 'workflow.start.sending' : 'workflow.start.submit')}
          </Button>
        </span>
      )}
    >
      <fieldset className="workflow-form" disabled={start.sending}>
        {notice && <Notice tone="warning" role="alert"><VisibleText text={notice} /></Notice>}
        {readError && (
          <Notice tone="danger" role="alert" sub={readError.error} action={<Button size="sm" onClick={retry}>{t('workflow.retry')}</Button>}>
            {t('workflow.loadFailed')}
          </Notice>
        )}
        {(!workflows.data || !profiles.data || !servers) && !readError && <LoadingState />}
        {offered && <WorkflowField id={ids.workflow} list={offered} value={workflowName} onChange={setWorkflow} />}
        <FormField label={requestLabel} htmlFor={ids.request}>
          <FormTextarea
            id={ids.request}
            rows={5}
            maxLength={REQUEST_MAX}
            value={request}
            onChange={(event) => {
              setRequest(event.target.value);
              saveDraft(draftKey, event.target.value);
            }}
            onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) submitByKey(); }}
          />
        </FormField>
        {filled && <p className="workflow-meta" role="status">{t(`workflow.start.filled.${filled}`)}</p>}
        {many && <p className="workflow-meta">{t('workflow.batchStart.requestScope')}</p>}
        {/* A batch makes a PR only by a step of its own workflow that pushes. */}
        {(!many || batchPreview?.batch.pushes) && (
          <label className="workflow-skip-pr">
            <input
              type="checkbox"
              checked={skipPr ?? false}
              onChange={(event) => {
                const value = event.target.checked;
                setSkipPrChoice(value);
                saveWorkflowSkipPrDraft(thread.id, value);
              }}
            />
            <span>
              <span className="workflow-skip-pr-label">{t('workflow.start.skipPr')}</span>
              <span className="workflow-meta">{t('workflow.start.skipPrHint')}</span>
            </span>
          </label>
        )}
        {goneProfile !== null && profileName === '' && (
          <Notice tone="warning" role="status"><VisibleText text={t('workflow.start.profileGone', { name: goneProfile })} /></Notice>
        )}
        <div className="workflow-fields">
          {profiles.data && (
            <ProfileField id={ids.profile} list={profiles.data} value={profileName} onChange={setProfile}
              onSettings={() => { close(); navigate(paths.settings('execution-profiles')); }}
            />
          )}
          {servers && <ServerField id={ids.server} servers={servers} value={serverName} onChange={setServer} />}
          {serverName !== '' && (
            <FormField label={t(many ? 'workflow.batchStart.summary.base' : 'workflow.start.baseBranch')} htmlFor={ids.base}>
              <BranchInput id={ids.base} value={baseBranch} onChange={setBaseBranch} serverName={serverName} projectId={projectId}
                placeholder={preview?.target.baseBranch ?? ''} />
            </FormField>
          )}
          {serverName !== '' && workspace === 'new' && (
            <FormField label={t(many ? 'workflow.batchStart.summary.branch' : 'workflow.start.workBranch')} htmlFor={ids.work}>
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
        {nested && <Notice tone="info">{t('workflow.batchStart.nested')}</Notice>}
        {many && !nested && (
          <BatchTargets threadId={thread.id} projectId={projectId} batch={batch} preview={batchPreview} current={current}
            marks={new Set([...(change?.items ?? []), ...batch.unseenTexts])} headRef={headRef} onOpenThread={openSubthread} />
        )}
        {error && (
          <Notice tone="danger" role="alert" sub={error.error} action={<Button size="sm" onClick={refresh}>{t('workflow.retry')}</Button>}>
            {t('workflow.start.previewFailed')}
          </Notice>
        )}
        {body && !preview && !error && <LoadingState />}
        {preview && <PushNotices preview={preview} />}
        {preview && (
          <div ref={stepList} tabIndex={-1} role="group" aria-label={t('workflow.start.previewLabel')} className="workflow-preview" aria-busy={!current || undefined}>
            {general.length > 0 && (
              <Notice tone="danger" role="alert">
                <ul className="workflow-problems" data-problem tabIndex={-1}>
                  {general.map((problem, index) => (
                    <li key={index}>
                      <ProblemText problem={problem} />
                      {problem.threadId !== undefined && (
                        <Button size="sm" onClick={() => openSubthread(problem.threadId!, titleOf(problem.threadId!))}>
                          <VisibleText text={t('workflow.batchStart.openNamed', { name: titleOf(problem.threadId) })} />
                        </Button>
                      )}
                      {problem.code === 'trust_required' && problem.detail !== undefined && (
                        <Button size="sm" onClick={() => void trust(problem.detail!)}>{t('workflow.start.trust')}</Button>
                      )}
                    </li>
                  ))}
                </ul>
              </Notice>
            )}
            {batchPreview && batch.selection.items.length > 0 && (
              <BatchSummary preview={batchPreview} items={batch.selection.items} titleOf={titleOf} />
            )}
            <StepPreviewList steps={preview.steps} problems={preview.problems} marks={change?.marks} />
            {/* Where there is nothing to open one from, or it may not come of it, the notice above says so. */}
            {!many && (preview.target.skipPr || outlook === 'made') && (
              <p className="workflow-meta" role="status">
                {t(preview.target.skipPr ? 'workflow.start.skipPr' : 'workflow.start.createPr')}
              </p>
            )}
            {!many && outlook !== 'no' && <PrTarget target={preview.target} />}
            {preview.externalText && (
              <ExternalTextCheck
                text={preview.externalText}
                checked={!unreadOwn}
                onChange={(checked) => setReadExternal(checked ? external : null)}
                headRef={externalHead}
              />
            )}
          </div>
        )}
        {batchPreview && batch.selection.items.length > 0 && (
          <p className="workflow-footline">
            {[
              t('workflow.batchStart.summary.countValue', { count: batch.selection.items.length }),
              t('workflow.batchStart.footParallel', { count: batchPreview.batch.maxParallel }),
              t(`workflow.batchStart.foot.${prOf(batchPreview)}`),
            ].join(t('workflow.batchStart.footSeparator'))}
          </p>
        )}
        <p className="workflow-meta" role="status">
          {missing ? t(`workflow.start.missing.${missing}`) : !current && !error && !noBatch ? t('workflow.start.checking')
            : unreadItems.length > 0 ? t('workflow.batchStart.unread', { count: unreadItems.length })
              : unread ? t('workflow.start.externalUnread') : ''}
        </p>
        {toFix > 0 && (
          <div className="workflow-to-fix">
            <p className="batch-problem" role="status">{t(problemCount === 0 ? 'workflow.batchStart.toLook' : 'workflow.batchStart.toFix', { count: toFix })}</p>
            <Button size="sm" onClick={toFirstFix}>{t('workflow.batchStart.toFirstFix')}</Button>
          </div>
        )}
        {unread && (
          <div>
            <Button size="sm" onClick={toUnread}>{t('workflow.start.toExternal')}</Button>
          </div>
        )}
        {change && (
          <div ref={changeNotice} tabIndex={-1} className="workflow-said">
            <Notice
              tone="warning"
              role="alert"
              sub={change.removed.length > 0 ? <VisibleText text={t('workflow.start.removed', { steps: change.removed.join(', ') })} />
                : change.marks.size === 0 && change.items.size === 0 ? t('workflow.start.changedBeyondSteps') : undefined}
              action={<Button size="sm" onClick={lookedAt}>{t('workflow.start.seen')}</Button>}
            >
              {t('workflow.start.changed')}
            </Notice>
          </div>
        )}
      </fieldset>
    </Modal>
  );
}
