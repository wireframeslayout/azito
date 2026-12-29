import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { matchWorkspacePath, paths } from '../../../paths';
import { useTerminalTheme } from '../../../hooks/useTerminalTheme';
import { useWorkspaceCatalog } from '../../../hooks/useWorkspaceCatalog';
import { useWorkspaceTargets } from '../../../hooks/useWorkspaceTargets';
import { Button, EmptyState } from '../../ui';
import { useFrame } from '../FrameProvider';
import { readCurrentProjectId, useReturnToCurrentFrame } from '../useReturnToCurrentFrame';
import { readNextProjectId, saveNextProjectId } from './nextFrameStorage';
import { destinationFor, requestFromLocation, taskRequest, terminalRequest, type OpenRequest } from './openRequest';
import OpenElsewhereNotice from './OpenElsewhereNotice';

/** The project of the URL, else the one this screen remembered. It also gives the terminal theme its project. */
function useNextProject(urlId: string | undefined): string | null {
  const { setActiveProjectId } = useTerminalTheme();
  const [remembered, setRemembered] = useState(readNextProjectId);
  const projectId = urlId ?? remembered;

  useEffect(() => {
    if (!urlId) return;
    setRemembered(urlId);
    saveNextProjectId(urlId);
  }, [urlId]);
  useEffect(() => { setActiveProjectId(projectId); }, [projectId, setActiveProjectId]);

  return projectId;
}

/** Takes what search, notifications and URLs ask to open: this screen cannot show any of it yet. */
function useOpenRequests(urlId: string | undefined): [OpenRequest | null, () => void] {
  const location = useLocation();
  const navigate = useNavigate();
  const { setOnOpenTask, setOnOpenInTerminal } = useWorkspaceTargets();
  const [request, setRequest] = useState<OpenRequest | null>(null);
  const urlIdRef = useRef(urlId);
  urlIdRef.current = urlId;

  useEffect(() => {
    setOnOpenTask((taskId, projectId) => setRequest(taskRequest(taskId, projectId)));
    setOnOpenInTerminal((req) => setRequest(terminalRequest(req, urlIdRef.current)));
    return () => {
      setOnOpenTask(null);
      setOnOpenInTerminal(null);
    };
  }, [setOnOpenTask, setOnOpenInTerminal]);

  useEffect(() => {
    const incoming = requestFromLocation(location.search, location.state, urlIdRef.current);
    if (!incoming) return;
    setRequest(incoming);
    navigate(location.pathname, { replace: true, state: {} });
  }, [location.search, location.state, location.pathname, navigate]);

  return [request, () => setRequest(null)];
}

/** The new screen (still being built): the place of its one-column sidebar and of the content. */
export default function NextFrame() {
  const { t } = useTranslation(['workspace', 'common']);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const urlId = matchWorkspacePath(pathname)?.id;
  const projectId = useNextProject(urlId);
  const { allProjects, allTasks, projectsLoaded, error } = useWorkspaceCatalog();
  const { switchFrame } = useFrame();
  const returnToCurrent = useReturnToCurrentFrame();
  const [request, closeRequest] = useOpenRequests(urlId);

  const project = allProjects.find((p) => String(p.id) === projectId);
  const projectLabel = project?.name
    ?? (projectId !== null && !projectsLoaded
      ? t(error ? 'workspace:frame.next.projectError' : 'common:states.loading')
      : t('workspace:frame.next.noProject'));

  const openInCurrent = () => {
    if (!request) return;
    const owner = request.projectId
      ?? allTasks.find((task) => task.id === request.taskId)?.projectId
      ?? readCurrentProjectId();
    void switchFrame('current', destinationFor(request, owner));
  };

  return (
    <div className="next-frame">
      <aside className="next-frame-sidebar" aria-label={t('workspace:frame.next.sidebar')}>
        <h2 className="next-frame-title">{t('workspace:frame.next.title')}</h2>
        <dl className="next-frame-project">
          <dt>{t('workspace:frame.next.project')}</dt>
          <dd>{projectLabel}</dd>
        </dl>
        <div className="next-frame-actions">
          <Button onClick={() => navigate(paths.settings('appearance'))}>{t('workspace:frame.next.settings')}</Button>
          <Button variant="primary" onClick={returnToCurrent}>{t('workspace:frame.next.back')}</Button>
        </div>
      </aside>
      <main className="next-frame-content">
        <EmptyState title={t('workspace:frame.next.emptyTitle')} description={t('workspace:frame.next.emptyDescription')} />
      </main>
      <OpenElsewhereNotice open={request !== null} onOpenInCurrent={openInCurrent} onClose={closeRequest} />
      <style>{`
        .next-frame { position: absolute; inset: 0; display: flex; overflow: hidden; }
        .next-frame-sidebar {
          flex: 0 0 260px; min-width: 0; overflow-y: auto;
          display: flex; flex-direction: column; gap: var(--space-4);
          padding: var(--space-4); background: var(--bg-card);
        }
        .next-frame-title { margin: 0; font-size: var(--font-lg); line-height: 1.4; color: var(--text); }
        .next-frame-project { margin: 0; }
        .next-frame-project dt { font-size: var(--font-xs); color: var(--text-dim); }
        .next-frame-project dd { margin: var(--space-1) 0 0; font-size: var(--font-md); color: var(--text); overflow-wrap: anywhere; }
        .next-frame-actions { display: flex; flex-wrap: wrap; gap: var(--space-2); }
        .next-frame-content { flex: 1; min-width: 0; overflow-y: auto; }
        @media (max-width: 768px) {
          .next-frame { flex-direction: column; overflow-y: auto; }
          .next-frame-sidebar { flex: 0 0 auto; overflow: visible; }
          .next-frame-content { flex: 1 0 auto; overflow: visible; }
        }
      `}</style>
    </div>
  );
}
