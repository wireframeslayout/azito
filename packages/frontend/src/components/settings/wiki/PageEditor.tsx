import { lazy, Suspense, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useConfirm } from '../../../hooks/useConfirm';
import { useToast } from '../../../hooks/useToast';
import FormField from '../../FormField';
import { Button, EyebrowBack, FormInput, FormSelect, LoadingState, Notice, SegmentedToggle } from '../../ui';
import { LoadBoundary } from './LoadBoundary';
import { MANUAL_EDIT } from './provenance';
import { useScopeLabel } from './ScopeChip';
import { useLoad } from './useLoad';
import { messageOf, pageInput, wikiCall } from './wikiApi';
import { WikiMarkdown } from './WikiMarkdown';
import { PAGE_KINDS, pageKey, scopeKey, type PageDetail, type PageKind, type PageRef, type Project, type WikiScope } from './wikiTypes';

const CodeEditorView = lazy(() => import('../../editor/CodeEditorView'));

interface EditorProps {
  projects: Project[];
  onCancel: () => void;
  onSaved: (ref: PageRef) => void;
  /** The change is waiting as a proposal: something has to be judged before it goes in. */
  onNeedsReview: (proposalId: number) => void;
  /** Whether closing this would lose something written. */
  onDirtyChange?: (dirty: boolean) => void;
}

interface FormProps extends EditorProps {
  page: PageDetail | null;
  initialScope: WikiScope;
}

interface Draft {
  scope: WikiScope;
  title: string;
  kind: PageKind;
  source: string;
  locked: boolean;
  body: string;
}

interface Made {
  proposalId: number;
  pageId: string;
}

/** A person's own change is proposed first; it is never an "automatic" one. */
async function propose(draft: Draft, page: PageDetail | null): Promise<Made> {
  const made = await wikiCall('POST /api/wiki/proposals', {
    body: {
      ...draft,
      locked: draft.locked && draft.scope.type === 'global' && draft.kind === 'rule',
      ...(page ? { pageId: page.pageId, baseVersion: page.version } : {}),
      conflict: 'none',
      autoApply: false,
      provenance: MANUAL_EDIT,
    },
  });
  return { proposalId: made.proposalId, pageId: made.pageId };
}

/** The revision the proposal has when it is made: what the person wrote and saw. */
const SENT_REVISION = 1;

/**
 * Applies the proposal as it was sent. Returns null when it is in; otherwise the reason it has to be looked at first
 * ('' when something has to be judged, or the page moved underneath). Throws when the proposal cannot be read.
 */
async function applyAsSent(made: Made): Promise<string | null> {
  const params = { id: String(made.proposalId) };
  const detail = await wikiCall('GET /api/wiki/proposals/:id', { params });
  // A newer revision was put onto a page the person has not seen.
  if (detail.revision !== SENT_REVISION || detail.secretFindings.length > 0 || detail.requiresUnseenConfirmation) return '';
  try {
    await wikiCall('POST /api/wiki/proposals/:id/apply', { params, body: { revision: SENT_REVISION } });
  } catch (err) {
    return messageOf(err);
  }
  return null;
}

function BodyField({ value, onChange, readOnly }: { value: string; onChange: (value: string) => void; readOnly: boolean }) {
  const { t } = useTranslation('wiki');
  const [mode, setMode] = useState<'source' | 'preview'>('source');
  return (
    <div className="wiki-stack" role="group" aria-label={t('editor.body')}>
      <div className="wiki-row">
        <span className="wiki-dim wiki-grow">{t('editor.body')}</span>
        <SegmentedToggle ariaLabel={t('editor.body')} value={mode} onChange={setMode}
          options={[{ value: 'source', label: t('editor.write') }, { value: 'preview', label: t('editor.preview') }]} />
      </div>
      {mode === 'source'
        ? <div className="wiki-editor"><Suspense fallback={<LoadingState />}><CodeEditorView value={value} language="markdown" onChange={onChange} readOnly={readOnly} /></Suspense></div>
        : <div className="wiki-card wiki-pad wiki-body" tabIndex={0}><WikiMarkdown content={value} /></div>}
    </div>
  );
}

function Fields({ draft, set, isNew, projects }: { draft: Draft; set: (patch: Partial<Draft>) => void; isNew: boolean; projects: Project[] }) {
  const { t } = useTranslation('wiki');
  const scopeLabel = useScopeLabel(projects);
  const scopes: WikiScope[] = [{ type: 'global' }, ...projects.map((p) => ({ type: 'project' as const, projectId: p.id }))];
  return (
    <>
      {isNew && (
        <FormField label={t('scope.label')} htmlFor="wiki-scope">
          <FormSelect id="wiki-scope" value={scopeKey(draft.scope)} onChange={(e) => set({ scope: scopes.find((s) => scopeKey(s) === e.target.value)! })}>
            {scopes.map((s) => <option key={scopeKey(s)} value={scopeKey(s)}>{scopeLabel(s)}</option>)}
          </FormSelect>
        </FormField>
      )}
      <FormField label={t('editor.title')} htmlFor="wiki-title" required>
        <FormInput id="wiki-title" value={draft.title} maxLength={200} onChange={(e) => set({ title: e.target.value })} />
      </FormField>
      <FormField label={t('editor.kind')} htmlFor="wiki-kind">
        <FormSelect id="wiki-kind" value={draft.kind} onChange={(e) => set({ kind: e.target.value as PageKind })}>
          {PAGE_KINDS.map((kind) => <option key={kind} value={kind}>{t(`kind.${kind}`)}</option>)}
        </FormSelect>
      </FormField>
      <FormField label={t('editor.source')} htmlFor="wiki-source" required>
        <FormInput id="wiki-source" value={draft.source} maxLength={200} onChange={(e) => set({ source: e.target.value })} />
      </FormField>
      {draft.scope.type === 'global' && draft.kind === 'rule' && (
        <label className="wiki-check">
          <input type="checkbox" checked={draft.locked} onChange={(e) => set({ locked: e.target.checked })} />
          {t('editor.locked')}
        </label>
      )}
    </>
  );
}

/** Asks before what was written is thrown away. */
export function useConfirmDiscard(): () => Promise<boolean> {
  const { t } = useTranslation('wiki');
  const confirm = useConfirm();
  return () => confirm({ title: t('editor.discard'), confirmLabel: t('editor.discardConfirm'), danger: true });
}

function EditorForm({ page, initialScope, projects, onCancel, onSaved, onNeedsReview, onDirtyChange }: FormProps) {
  const { t } = useTranslation(['wiki', 'common']);
  const confirmDiscard = useConfirmDiscard();
  const { showToast } = useToast();
  const [initial] = useState<Draft>(() => ({
    scope: page?.scope ?? initialScope,
    title: page?.title ?? '',
    kind: page?.kind ?? 'fact',
    source: page?.source ?? '',
    locked: page?.locked ?? false,
    body: page?.body ?? '',
  }));
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The proposal of this edit, once made: saving again goes on with it instead of making another. */
  const [made, setMade] = useState<Made | null>(null);
  const set = (patch: Partial<Draft>) => setDraft((old) => ({ ...old, ...patch }));
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const complete = draft.title.trim() !== '' && draft.source.trim() !== '' && draft.body.trim() !== '';
  useEffect(() => {
    if (!dirty) return;
    onDirtyChange?.(true);
    return () => onDirtyChange?.(false);
    // Told when it changes, not each time the caller makes the function anew.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty]);

  const submit = async () => {
    setSaving(true);
    setError(null);
    let proposed = made;
    try {
      proposed ??= await propose(draft, page);
      setMade(proposed);
      const reason = await applyAsSent(proposed);
      if (reason === null) {
        showToast(t('editor.saved'));
        onSaved({ scope: draft.scope, pageId: proposed.pageId });
        return;
      }
      showToast(reason || t('editor.needsReview'), { error: reason !== '' });
      onNeedsReview(proposed.proposalId);
    } catch (err) {
      setError(proposed ? t('editor.checkFailed', { error: messageOf(err) }) : messageOf(err));
      setSaving(false);
    }
  };
  const cancel = async () => {
    if (!dirty || await confirmDiscard()) onCancel();
  };

  return (
    <form className="wiki-stack" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <div><EyebrowBack label={t('tabs.pages')} onBack={() => void cancel()} /></div>
      <h3 className="wiki-title">{page ? t('editor.editTitle') : t('pages.new')}</h3>
      <fieldset className="wiki-fields" disabled={made !== null}><Fields draft={draft} set={set} isNew={!page} projects={projects} /></fieldset>
      <BodyField value={draft.body} onChange={(body) => set({ body })} readOnly={made !== null} />
      {error && <Notice tone="danger" role="alert">{error}</Notice>}
      <div className="wiki-row wiki-end">
        <Button size="sm" type="button" onClick={() => void cancel()}>{t('common:actions.cancel')}</Button>
        {made && !saving && <Button size="sm" type="button" onClick={() => onNeedsReview(made.proposalId)}>{t('editor.openProposal')}</Button>}
        <Button size="sm" variant="primary" type="submit" loading={saving} disabled={!complete || (page !== null && !dirty)}>
          {made ? t('editor.resume') : t('common:actions.save')}
        </Button>
      </div>
    </form>
  );
}

function ExistingPage({ target, ...rest }: Omit<FormProps, 'page'> & { target: PageRef }) {
  const loaded = useLoad(() => wikiCall('GET /api/wiki/pages/:pageId', pageInput(target)), pageKey(target));
  return <LoadBoundary loaded={loaded}>{(page) => <EditorForm page={page} {...rest} />}</LoadBoundary>;
}

export function PageEditor({ target, ...rest }: Omit<FormProps, 'page'> & { target: PageRef | null }) {
  return target ? <ExistingPage target={target} {...rest} /> : <EditorForm page={null} {...rest} />;
}
