import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiAt, callApiWithStatusAt } from '../../../../api/contractClient';
import type { RouteResponse } from '@azito/contract';
import { useConfirm } from '../../../../hooks/useConfirm';
import { useToast } from '../../../../hooks/useToast';
import { failureOf } from '../../../../lib/failureReason';
import { okBody } from '../git/gitOverview';
import { useSeenAgain } from '../../../../hooks/useSeenAgain';
import { useOpenNewThread } from '../useOpenNewThread';
import { useOpenThread } from '../useOpenThread';
import ReadScopeGate from '../../../ReadScopeGate';
import { repoDisplayName } from '../../../../lib/gitProvider';
import { repositoryUrlForForm } from '../../../../lib/repositoryForm';
import IssueDetailPanel from '../../../IssueDetailPanel';
import IssueListPanel from '../../../IssueListPanel';
import { AddRepositoryModal, EditRepositoryModal } from '../../../settings/RepositoryModals';
import { Button, EmptyState, LoadingState, Notice, ListRow, ListRowGroup } from '../../../ui';
import { focusWhenUsable } from '../tabs/focusWhenUsable';
import { Icon } from '../../../ui/Icon';
import type { ProjectSectionProps } from './projectSections';

type Repository = { id: number; url: string | null; name: string | null; provider: string; owner: string | null; repoName: string | null; hasToken: boolean };
type Issue = { number: number; title: string; body: string | null; state: string; htmlUrl: string };
type Candidate = { serverName: string; relativePath: string; remote: { name: string; url: string; provider: string; owner: string | null; repoName: string | null } };
type Discovery = { loading: boolean; error?: string; candidates: Candidate[] };

export default function ProjectRepositories(props: ProjectSectionProps) {
  return <ReadScopeGate><Repositories {...props} /></ReadScopeGate>;
}

function Repositories({ data, isVisible, setData }: ProjectSectionProps) {
  const { t } = useTranslation(['git', 'workspace', 'common']);
  const projectId = data.projectId!;
  const { showToast } = useToast();
  const confirm = useConfirm();
  const openNewThread = useOpenNewThread();
  const openThread = useOpenThread();
  /** Threads of the open issue may have been made while the section was out of sight. */
  const [seen, setSeen] = useState(0);
  useSeenAgain(isVisible, () => setSeen((nth) => nth + 1));
  const [repositories, setRepositories] = useState<Repository[]>([]);
  const [servers, setServers] = useState<Array<{ serverName: string; workingDirectory: string | null }>>([]);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const hasLoadedRef = useRef(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [discovery, setDiscovery] = useState<Record<string, Discovery>>({});
  const [addOpen, setAddOpen] = useState(false);
  const [editing, setEditing] = useState<Repository | null>(null);
  const [issue, setIssue] = useState<{ number: number; title: string } | null>(null);
  const request = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  // Only in this section (another tab may show the same), and once it can be seen.
  const focusInside = (selector: string) => focusWhenUsable(() => {
    const element = root.current?.querySelector<HTMLElement>(selector);
    return element?.closest('[hidden]') ? null : element;
  });
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;
  const setDataRef = useRef(setData);
  setDataRef.current = setData;
  const selectedRepository = useRef(data.repositories?.repositoryId);
  selectedRepository.current = data.repositories?.repositoryId;
  const selectedId = data.repositories?.repositoryId ?? repositories[0]?.id;
  const selected = repositories.find((repo) => repo.id === selectedId);

  useEffect(() => {
    setHasLoaded(false);
    hasLoadedRef.current = false;
    setLoading(true);
    setIssue(null);
    setDiscovery({});
  }, [projectId]);

  const refresh = useCallback(async () => {
    const id = ++request.current;
    if (!hasLoadedRef.current) setLoading(true);
    setLoadError(null);
    try {
      const [project, projectServers] = await Promise.all([
        okBody<RouteResponse<'GET /api/projects/:id'>>(callApiWithStatusAt('GET /api/projects/:id', `/projects/${projectId}`)),
        okBody<RouteResponse<'GET /api/projects/:id/servers'>>(callApiWithStatusAt('GET /api/projects/:id/servers', `/projects/${projectId}/servers`)),
      ]);
      if (id !== request.current) return;
      setRepositories(project.repositories);
      setServers(projectServers.map((server) => ({ serverName: server.serverName, workingDirectory: server.workingDirectory })));
      setDataRef.current({ repositories: { repositoryId: project.repositories.some((repo) => repo.id === selectedRepository.current) ? selectedRepository.current : project.repositories[0]?.id } });
      setHasLoaded(true);
      hasLoadedRef.current = true;
    } catch (error) {
      if (id === request.current) setLoadError((error as Error).message);
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => { if (isVisible) void refresh(); }, [isVisible, refresh]);

  const discover = useCallback(async (serverName: string) => {
    setDiscovery((current) => ({ ...current, [serverName]: { loading: true, candidates: current[serverName]?.candidates ?? [] } }));
    try {
      const response = await callApiAt('GET /api/projects/:id/servers/:serverName/discover-repositories', `/projects/${projectId}/servers/${encodeURIComponent(serverName)}/discover-repositories`);
      const failure = await failureOf(Promise.resolve(response));
      if (failure) throw new Error(failure);
      if (projectIdRef.current !== projectId) return;
      const candidates = response.repositories.flatMap((folder) => folder.remotes.filter((remote) => !remote.alreadyRegistered).map((remote) => ({ serverName, relativePath: folder.relativePath, remote })));
      setDiscovery((current) => ({ ...current, [serverName]: { loading: false, candidates } }));
    } catch (error) {
      if (projectIdRef.current !== projectId) return;
      setDiscovery((current) => ({ ...current, [serverName]: { loading: false, candidates: current[serverName]?.candidates ?? [], error: (error as Error).message } }));
    }
  }, [projectId]);

  useEffect(() => {
    if (!isVisible) return;
    for (const server of servers) if (server.workingDirectory && !discovery[server.serverName]) void discover(server.serverName);
  }, [isVisible, servers, discovery, discover]);

  const select = useCallback((repositoryId: number) => {
    setIssue(null);
    setDataRef.current({ repositories: { repositoryId } });
  }, []);

  const register = useCallback(async (candidate: Candidate) => {
    const remote = candidate.remote;
    try {
      const result = await callApiAt('POST /api/projects/:id/repositories', `/projects/${projectId}/repositories`, { body: {
        url: remote.url, provider: remote.provider, owner: remote.owner ?? undefined, repo_name: remote.repoName ?? undefined,
      } });
      const failure = await failureOf(Promise.resolve(result));
      if (failure) throw new Error(failure);
      await refresh();
      select(result.id);
      await discover(candidate.serverName);
    } catch (error) {
      showToast(t('common:errors.saveFailed', { error: (error as Error).message }));
    }
  }, [projectId, refresh, select, discover, showToast, t]);

  const remove = async (repo: Repository) => {
    const accepted = await confirm({ title: t('repo.removeConfirmTitle'), message: t('repo.removeConfirmMessage'), danger: true });
    if (!accepted) return;
    const failure = await failureOf(callApiAt('DELETE /api/projects/:id/repositories/:rid', `/projects/${projectId}/repositories/${repo.id}`));
    if (failure) return showToast(t('common:errors.deleteFailed', { error: failure }));
    if (selectedId === repo.id) setIssue(null);
    await refresh();
  };

  const repositoryName = (repo: Repository) => repo.name || (repo.owner && repo.repoName ? `${repo.owner}/${repo.repoName}` : repoDisplayName(repositoryUrlForForm(repo.url)) || t('repo.repository'));
  const startIssue = (selectedRepo: Repository, selectedIssue: Issue) => {
    const { owner, repoName, provider } = selectedRepo;
    openNewThread({ projectId, issueReference: {
      url: selectedIssue.htmlUrl, title: selectedIssue.title,
      ...(owner && repoName && (provider === 'github' || provider === 'gitlab') ? { provider, ref: `${owner}/${repoName}#${selectedIssue.number}` } : {}),
    } });
  };

  if (loading && !hasLoaded) return <LoadingState />;

  return (
    <div ref={root} className={`project-repositories${issue ? ' has-issue' : ''}`}>
      <aside className="project-repositories-sidebar" aria-label={t('repo.repositories')}>
        {loadError && <Notice tone="danger" role="alert" action={<Button size="sm" onClick={() => void refresh()}>{t('common:actions.retry')}</Button>}>{loadError}</Notice>}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--space-2)' }}>
          <strong>{t('repo.repositories')}</strong>
          <Button size="sm" aria-label={t('repo.addRepository')} onClick={() => setAddOpen(true)}><Icon name="plus" size={14} /></Button>
        </div>
        {repositories.length === 0 && <EmptyState title={t('repo.noRepositories')} />}
        <ListRowGroup>{repositories.map((repo) => <ListRow key={repo.id} size="sm" title={repositoryName(repo)} selected={repo.id === selectedId} onClick={() => select(repo.id)} rightActions={<><Button size="sm" aria-label={`${t('common:actions.edit')} ${repositoryName(repo)}`} onClick={() => setEditing(repo)}><Icon name="edit" size={14} /></Button><Button size="sm" aria-label={`${t('common:actions.remove')} ${repositoryName(repo)}`} onClick={() => void remove(repo)}><Icon name="close" size={14} /></Button></>} />)}</ListRowGroup>
        <section className="project-repositories-discovered" aria-label={t('repo.discovered')}>
          <strong>{t('repo.discovered')}</strong>
          {servers.filter((server) => server.workingDirectory).map((server) => {
            const found = discovery[server.serverName];
            return <div key={server.serverName} style={{ marginTop: 'var(--space-2)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-2)' }}><span>{server.serverName}</span><Button size="sm" disabled={found?.loading} onClick={() => void discover(server.serverName)}>{found?.loading ? t('common:states.loading') : t('common:actions.refresh')}</Button></div>
              {found?.error && <Notice tone="danger" role="alert" action={<Button size="sm" onClick={() => void discover(server.serverName)}>{t('common:actions.retry')}</Button>}>{t('repo.discoveryFailed')}</Notice>}
              {found?.candidates.map((candidate) => <Button key={`${candidate.relativePath}:${candidate.remote.url}`} size="sm" style={{ width: '100%', marginTop: 'var(--space-1)', justifyContent: 'space-between' }} onClick={() => void register(candidate)}>{candidate.remote.owner && candidate.remote.repoName ? `${candidate.remote.owner}/${candidate.remote.repoName}` : candidate.remote.name}<Icon name="plus" size={14} /></Button>)}
            </div>;
          })}
        </section>
      </aside>
      <main className="project-repositories-content">
        {selected && <div className="project-repositories-list" hidden={!!issue}>
          <IssueListPanel key={`${selected.id}:${selected.url}:${selected.provider}:${selected.owner ?? ''}:${selected.repoName ?? ''}`} projectId={projectId} repository={{ id: selected.id, url: selected.url ?? '', name: selected.name ?? undefined, provider: selected.provider, owner: selected.owner ?? undefined, repoName: selected.repoName ?? undefined }} onOpenIssue={(item) => { setIssue({ number: item.number, title: item.title }); focusInside('[data-issue-back]'); }} showImportAction={false} refreshKey={seen} />
        </div>}
        {issue && selected && <IssueDetailPanel projectId={projectId} repoId={selected.id} owner={selected.owner ?? ''} repo={selected.repoName ?? ''} refreshKey={seen} issueNumber={issue.number} onBackToList={() => { setIssue(null); focusInside(`[data-project-issue="${issue.number}"]`); }} onStartThread={(item) => startIssue(selected, item)} onViewThread={(thread) => openThread({ threadId: thread.id, title: thread.title, focus: true })} />}
        {!selected && <EmptyState title={t('repo.noRepositories')} />}
      </main>
      <AddRepositoryModal open={addOpen} projectId={projectId} onAdded={(repositoryId) => { setAddOpen(false); void refresh().then(() => select(repositoryId)); }} onClose={() => setAddOpen(false)} />
      {editing && <EditRepositoryModal open projectId={projectId} repository={editing} onSaved={() => { setEditing(null); setIssue(null); void refresh(); }} onClose={() => setEditing(null)} />}
    </div>
  );
}
