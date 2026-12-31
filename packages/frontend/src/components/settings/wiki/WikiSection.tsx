import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, FormSelect, Notice, SegmentedToggle } from '../../ui';
import { useCloseOnBack } from '../../../hooks/useCloseOnBack';
import { useSeenAgain } from '../../../hooks/useSeenAgain';
import { openConflicts } from './conflicts';
import { HistoryList } from './HistoryList';
import { LoadBoundary } from './LoadBoundary';
import { PageEditor, useConfirmDiscard } from './PageEditor';
import { PageList } from './PageList';
import { PageView } from './PageView';
import { ProposalList } from './ProposalList';
import { useLoad } from './useLoad';
import { wikiCall } from './wikiApi';
import { WikiSettingsForm } from './WikiSettingsForm';
import { inScope, pageKey, type PageRef, type Project, type Proposal, type ScopeFilter, type WikiScope, type WikiView } from './wikiTypes';

/** What is looked at, for a caller that keeps it. */
export interface WikiSelection {
  view: WikiView;
  scope: ScopeFilter;
  /** The page shown instead of the list. */
  page: PageRef | null;
  /** The unfolded proposal. */
  proposalId: number | null;
}

interface WikiSectionProps {
  /** Given together: the caller keeps what is looked at. */
  selection?: WikiSelection;
  onSelectionChange?: (next: WikiSelection) => void;
  /** Given where the settings are elsewhere: a way there takes the place of their tab. */
  onOpenSettings?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  /** False while it is put away: it is read again when seen again. */
  isVisible?: boolean;
  /** "Back" leaves the page or the editor for what it was opened from, but not what has been written. */
  closesOnBack?: boolean;
}

const FIRST_SELECTION: WikiSelection = { view: 'pages', scope: 'all', page: null, proposalId: null };

/** Throws while the wiki cannot be used, so that what was read before stays. */
async function loadOverview() {
  const status = await wikiCall('GET /api/wiki/status');
  if (!status.available) throw new Error(status.reason);
  const [projects, pending, stale, failed, history] = await Promise.all([
    wikiCall('GET /api/projects'),
    wikiCall('GET /api/wiki/proposals', { query: { status: 'pending' } }),
    wikiCall('GET /api/wiki/proposals', { query: { status: 'stale' } }),
    wikiCall('GET /api/wiki/proposals', { query: { status: 'failed' } }),
    wikiCall('GET /api/wiki/history'),
  ]);
  return { projects, pending, stuck: [...stale, ...failed], conflicts: openConflicts(history) };
}

type Overview = Awaited<ReturnType<typeof loadOverview>>;

function countByPage(proposals: Proposal[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const p of proposals) counts.set(pageKey(p), (counts.get(pageKey(p)) ?? 0) + 1);
  return counts;
}

function initialScopeOf(scope: ScopeFilter, projects: Project[]): WikiScope {
  if (scope === 'global') return { type: 'global' };
  if (scope !== 'all') return { type: 'project', projectId: Number(scope) };
  return projects.length > 0 ? { type: 'project', projectId: projects[0].id } : { type: 'global' };
}

interface WorkspaceProps extends Required<Pick<WikiSectionProps, 'selection' | 'onSelectionChange' | 'isVisible' | 'closesOnBack'>>, Pick<WikiSectionProps, 'onOpenSettings' | 'onDirtyChange'> {
  overview: Overview;
  revision: number;
  onChanged: () => void;
}

function Workspace({ overview, revision, onChanged, selection, onSelectionChange, onOpenSettings, onDirtyChange, isVisible, closesOnBack }: WorkspaceProps) {
  const { t } = useTranslation('wiki');
  const { projects, pending, stuck, conflicts } = overview;
  const { view, page, proposalId } = selection;
  // A kept scope may be of a project that is gone: the list of scopes has no entry for it.
  const scope = selection.scope === 'all' || selection.scope === 'global' || projects.some((p) => String(p.id) === selection.scope)
    ? selection.scope : 'all';
  /** The page being written; `target` null for a new one. */
  const [editing, setEditing] = useState<{ target: PageRef | null } | null>(null);
  /** A proposal just made here, and what had been read by then: that does not have it yet. */
  const [made, setMade] = useState<{ id: number; before: Overview } | null>(null);
  // Decided or removed somewhere else: what is decided here is let go of at once.
  const isGone = proposalId !== null && ![...pending, ...stuck].some((p) => p.id === proposalId)
    && !(made?.id === proposalId && made.before === overview);
  // A decision is answered later than it was asked: by then something else may be looked at.
  const latest = useRef(selection);
  latest.current = selection;
  const decided = (id: number) => {
    if (latest.current.proposalId === id) onSelectionChange({ ...latest.current, proposalId: null });
  };
  const counts = countByPage(pending);
  const waiting = pending.filter((p) => inScope(p.scope, scope)).length;
  const select = (patch: Partial<WikiSelection>) => onSelectionChange({ ...selection, ...patch });
  const show = (next: WikiView) => { select({ view: next, page: null, proposalId: null }); };
  const openPage = (target: PageRef) => select({ page: target });
  useSeenAgain(isVisible, onChanged);
  const isDirty = useRef(false);
  const confirmDiscard = useConfirmDiscard();
  useCloseOnBack(closesOnBack && isVisible && (editing !== null || page !== null), () => {
    if (isDirty.current) {
      // Asked as "Cancel" does; this entry stays until the answer.
      void confirmDiscard().then((discard) => { if (discard) setEditing(null); });
      return false;
    }
    if (editing) setEditing(null);
    else select({ page: null });
  });

  if (editing) {
    return (
      <PageEditor
        target={editing.target}
        projects={projects}
        initialScope={initialScopeOf(scope, projects)}
        onDirtyChange={(dirty) => {
          isDirty.current = dirty;
          onDirtyChange?.(dirty);
        }}
        onCancel={() => setEditing(null)}
        onSaved={(target) => { onChanged(); setEditing(null); openPage(target); }}
        onNeedsReview={(id) => { setMade({ id, before: overview }); onChanged(); setEditing(null); select({ view: 'proposals', page: null, proposalId: id }); }}
      />
    );
  }

  return (
    <div className="wiki-stack">
      <div className="wiki-row">
        <SegmentedToggle
          ariaLabel={t('tabs.label')}
          value={view}
          onChange={show}
          wrap
          options={[
            { value: 'pages', label: t('tabs.pages') },
            { value: 'proposals', label: waiting > 0 ? t('tabs.proposalsCount', { count: waiting }) : t('tabs.proposals') },
            { value: 'history', label: t('tabs.history') },
            ...(onOpenSettings ? [] : [{ value: 'settings' as const, label: t('tabs.settings') }]),
          ]}
        />
        <span className="wiki-grow" />
        {onOpenSettings && <Button size="sm" onClick={onOpenSettings}>{t('tabs.openSettings')}</Button>}
        {view !== 'settings' && !page && (
          <FormSelect aria-label={t('scope.label')} style={{ width: 'auto', maxWidth: '100%' }} value={scope} onChange={(e) => select({ scope: e.target.value as ScopeFilter })}>
            <option value="all">{t('scope.all')}</option>
            <option value="global">{t('scope.global')}</option>
            {projects.map((p) => <option key={p.id} value={String(p.id)}>{p.name}</option>)}
          </FormSelect>
        )}
      </div>
      {conflicts.length > 0 && (
        <Notice tone="warning" role="alert" action={<Button size="sm" onClick={() => show('history')}>{t('tabs.history')}</Button>}
          sub={t('conflict.next')}>
          {t('conflict.title', { count: conflicts.length })}
        </Notice>
      )}
      {page ? (
        <PageView
          target={page}
          projects={projects}
          pending={counts.get(pageKey(page)) ?? 0}
          revision={revision}
          onBack={() => select({ page: null })}
          onEdit={() => setEditing({ target: page })}
          onShowProposals={() => show('proposals')}
          onChanged={onChanged}
        />
      ) : (
        <>
          {view === 'pages' && <PageList scope={scope} projects={projects} pending={counts} revision={revision} onOpen={openPage} onNew={() => setEditing({ target: null })} />}
          {view === 'proposals' && isGone && <Notice tone="info">{t('proposal.notFound')}</Notice>}
          {view === 'proposals' && <ProposalList scope={scope} projects={projects} waiting={pending} stuck={stuck} open={proposalId} onOpenChange={(id) => select({ proposalId: id })} onDecided={decided} onChanged={onChanged} />}
          {view === 'history' && <HistoryList scope={scope} projects={projects} revision={revision} onOpen={openPage} onChanged={onChanged} />}
          {view === 'settings' && <WikiSettingsForm />}
        </>
      )}
    </div>
  );
}

/** Settings → Wiki. When the hub cannot use the wiki (no git, a broken repository), only that and what to do is shown. */
export default function WikiSection({ selection, onSelectionChange, onOpenSettings, onDirtyChange, isVisible = true, closesOnBack = false }: WikiSectionProps) {
  const { t } = useTranslation(['wiki', 'common']);
  const [own, setOwn] = useState(FIRST_SELECTION);
  const [revision, setRevision] = useState(0);
  const status = useLoad(() => wikiCall('GET /api/wiki/status'), 'status');
  const overview = useLoad(loadOverview, 'overview');
  const changed = () => {
    setRevision((r) => r + 1);
    overview.reload();
  };

  return (
    <LoadBoundary loaded={status}>
      {(state) => (state.available ? (
        <LoadBoundary loaded={overview}>
          {(data) => (
            <Workspace overview={data} revision={revision} onChanged={changed} selection={selection ?? own} onSelectionChange={onSelectionChange ?? setOwn}
              onOpenSettings={onOpenSettings} onDirtyChange={onDirtyChange} isVisible={isVisible} closesOnBack={closesOnBack} />
          )}
        </LoadBoundary>
      ) : (
        <Notice tone="danger" role="alert" sub={t('unavailable.next')}
          action={<Button size="sm" onClick={() => { status.reload(); overview.reload(); }}>{t('common:actions.retry')}</Button>}>
          {t('unavailable.title')}
          <div className="wiki-dim">{state.reason}</div>
        </Notice>
      ))}
    </LoadBoundary>
  );
}
