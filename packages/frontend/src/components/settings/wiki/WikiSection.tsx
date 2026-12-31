import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, FormSelect, Notice, SegmentedToggle } from '../../ui';
import { useCloseOnBack } from '../../../hooks/useCloseOnBack';
import { useSeenAgain } from '../../../hooks/useSeenAgain';
import { openConflicts } from './conflicts';
import { HistoryList } from './HistoryList';
import { LoadBoundary } from './LoadBoundary';
import { PageEditor } from './PageEditor';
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

async function loadOverview() {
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
  /** A proposal asked for from the start that no list has: decided or removed since it was looked at. */
  const [lost, setLost] = useState(() => (proposalId !== null && ![...pending, ...stuck].some((p) => p.id === proposalId) ? proposalId : null));
  const counts = countByPage(pending);
  const waiting = pending.filter((p) => inScope(p.scope, scope)).length;
  const select = (patch: Partial<WikiSelection>) => onSelectionChange({ ...selection, ...patch });
  const show = (next: WikiView) => { setLost(null); select({ view: next, page: null, proposalId: null }); };
  const openPage = (target: PageRef) => select({ page: target });
  useSeenAgain(isVisible, () => {
    // Not under what is being written: a reading that failed would take the writing with it.
    if (!editing) onChanged();
  });
  const isDirty = useRef(false);
  useCloseOnBack(closesOnBack && isVisible && (editing !== null || page !== null), () => {
    if (isDirty.current) return false;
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
        onNeedsReview={(id) => { onChanged(); setEditing(null); select({ view: 'proposals', page: null, proposalId: id }); }}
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
          {view === 'proposals' && lost !== null && lost === proposalId && <Notice tone="info">{t('proposal.notFound')}</Notice>}
          {view === 'proposals' && <ProposalList scope={scope} projects={projects} waiting={pending} stuck={stuck} open={proposalId} onOpenChange={(id) => select({ proposalId: id })} onChanged={onChanged} />}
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
  const overview = useLoad(async () => ((await wikiCall('GET /api/wiki/status')).available ? loadOverview() : null), 'overview');
  const changed = () => {
    setRevision((r) => r + 1);
    overview.reload();
  };

  return (
    <LoadBoundary loaded={status}>
      {(state) => (state.available ? (
        <LoadBoundary loaded={overview}>
          {(data) => (data === null ? null : (
            <Workspace overview={data} revision={revision} onChanged={changed} selection={selection ?? own} onSelectionChange={onSelectionChange ?? setOwn}
              onOpenSettings={onOpenSettings} onDirtyChange={onDirtyChange} isVisible={isVisible} closesOnBack={closesOnBack} />
          ))}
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
