import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../../api/client';
import { errorMessageOf } from '../../../lib/apiResult';
import { Button, FormSelect, Notice, SegmentedToggle } from '../../ui';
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

/** What is on screen instead of the list of the current tab. */
type Drill = { type: 'page'; target: PageRef } | { type: 'edit'; target: PageRef | null } | null;

async function loadProjects(): Promise<Project[]> {
  const projects = await api<Project[]>('/projects');
  const refused = errorMessageOf(projects);
  if (refused) throw new Error(refused);
  return projects;
}

async function loadOverview() {
  const [projects, pending, stale, failed, history] = await Promise.all([
    loadProjects(),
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

function Workspace({ overview, revision, onChanged }: { overview: Overview; revision: number; onChanged: () => void }) {
  const { t } = useTranslation('wiki');
  const { projects, pending, stuck, conflicts } = overview;
  const [view, setView] = useState<WikiView>('pages');
  const [scope, setScope] = useState<ScopeFilter>('all');
  const [drill, setDrill] = useState<Drill>(null);
  const [openProposal, setOpenProposal] = useState<number | null>(null);
  const counts = countByPage(pending);
  const waiting = pending.filter((p) => inScope(p.scope, scope)).length;
  const show = (next: WikiView) => { setDrill(null); setOpenProposal(null); setView(next); };
  const openPage = (target: PageRef) => setDrill({ type: 'page', target });

  if (drill?.type === 'edit') {
    return (
      <PageEditor
        target={drill.target}
        projects={projects}
        initialScope={initialScopeOf(scope, projects)}
        onCancel={() => setDrill(drill.target ? { type: 'page', target: drill.target } : null)}
        onSaved={(target) => { onChanged(); openPage(target); }}
        onNeedsReview={(id) => { onChanged(); setDrill(null); setOpenProposal(id); setView('proposals'); }}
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
            { value: 'settings', label: t('tabs.settings') },
          ]}
        />
        <span className="wiki-grow" />
        {view !== 'settings' && !drill && (
          <FormSelect aria-label={t('scope.label')} style={{ width: 'auto', maxWidth: '100%' }} value={scope} onChange={(e) => setScope(e.target.value as ScopeFilter)}>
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
      {drill?.type === 'page' ? (
        <PageView
          target={drill.target}
          projects={projects}
          pending={counts.get(pageKey(drill.target)) ?? 0}
          revision={revision}
          onBack={() => setDrill(null)}
          onEdit={() => setDrill({ type: 'edit', target: drill.target })}
          onShowProposals={() => show('proposals')}
          onChanged={onChanged}
        />
      ) : (
        <>
          {view === 'pages' && <PageList scope={scope} projects={projects} pending={counts} onOpen={openPage} onNew={() => setDrill({ type: 'edit', target: null })} />}
          {view === 'proposals' && <ProposalList scope={scope} projects={projects} waiting={pending} stuck={stuck} initialOpen={openProposal} onChanged={onChanged} />}
          {view === 'history' && <HistoryList scope={scope} projects={projects} revision={revision} onOpen={openPage} onChanged={onChanged} />}
          {view === 'settings' && <WikiSettingsForm />}
        </>
      )}
    </div>
  );
}

/** Settings → Wiki. When the hub cannot use the wiki (no git, a broken repository), only that and what to do is shown. */
export default function WikiSection() {
  const { t } = useTranslation(['wiki', 'common']);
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
          {(data) => (data === null ? null : <Workspace overview={data} revision={revision} onChanged={changed} />)}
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
