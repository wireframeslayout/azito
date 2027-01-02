import { lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { matchSettingsPath, matchUnitPath, matchSidekickEditPath, matchServerPath, paths } from '../../paths';
import GlobalPageLayout from './GlobalPageLayout';
import { useFrame } from '../frame/FrameProvider';
import { useOpenTab } from '../frame/next/useOpenTab';
import ReadScopeGate from '../ReadScopeGate';

const Units = lazy(() => import('../../pages/Units'));
const Sidekicks = lazy(() => import('../../pages/Sidekicks'));
const GlobalSettingsPage = lazy(() => import('../settings/GlobalSettingsPage'));
const UnitFormView = lazy(() => import('../UnitFormView'));
const SidekickFormView = lazy(() => import('../SidekickFormView'));
const ProjectsPanel = lazy(() => import('../workspace/ProjectsPanel'));
const ProjectFormView = lazy(() => import('../ProjectFormView'));
const ServersListPage = lazy(() => import('../servers/ServersListPage'));
const ServerDetailPage = lazy(() => import('../servers/ServerDetailPage'));

function LoadingFallback() {
  const { t } = useTranslation('common');
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', color: 'var(--text-dim)', fontSize: 'var(--font-base)' }}>
      {t('states.loading')}
    </div>
  );
}

export default function GlobalPageShell() {
  const { t } = useTranslation('common');
  const location = useLocation();
  const navigate = useNavigate();
  const pathname = location.pathname;
  const isNextFrame = useFrame().frame !== 'current';
  const openTab = useOpenTab();

  const settingsMatch = matchSettingsPath(pathname);
  if (settingsMatch) {
    return (
      <GlobalPageLayout title={t('globalPages.titles.settings')}>
        <Suspense fallback={<LoadingFallback />}>
          <GlobalSettingsPage initialSection={settingsMatch.section} />
        </Suspense>
      </GlobalPageLayout>
    );
  }

  if (pathname === '/units') {
    return (
      <GlobalPageLayout title={t('globalPages.titles.units')}>
        <Suspense fallback={<LoadingFallback />}>
          <Units
            onOpenUnit={(unitId) => navigate(paths.unit(unitId))}
            onCreate={() => navigate(paths.unitNew())}
          />
        </Suspense>
      </GlobalPageLayout>
    );
  }

  if (pathname === '/units/new') {
    return (
      <GlobalPageLayout title={t('globalPages.titles.unitNew')}>
        <Suspense fallback={<LoadingFallback />}>
          <ReadScopeGate>
            <UnitFormView
              mode="create"
              onSaved={() => navigate(paths.units())}
              onCancel={() => navigate(paths.units())}
              backLabel={t('globalPages.titles.units')}
              onBack={() => navigate(paths.units())}
            />
          </ReadScopeGate>
        </Suspense>
      </GlobalPageLayout>
    );
  }

  const unitMatch = matchUnitPath(pathname);
  if (unitMatch) {
    const unitId = parseInt(unitMatch.id, 10);
    if (unitMatch.edit) {
      return (
        <GlobalPageLayout title={t('globalPages.titles.unitEdit')}>
          <Suspense fallback={<LoadingFallback />}>
            <ReadScopeGate>
              <UnitFormView
                mode="edit"
                unitId={unitId}
                onSaved={() => navigate(paths.units())}
                onCancel={() => navigate(paths.units())}
                backLabel={t('globalPages.titles.units')}
                onBack={() => navigate(paths.units())}
              />
            </ReadScopeGate>
          </Suspense>
        </GlobalPageLayout>
      );
    }
    return (
      <GlobalPageLayout title={t('globalPages.titles.unit', { id: unitId })}>
        <Suspense fallback={<LoadingFallback />}>
          <Units
            onOpenUnit={(id) => navigate(paths.unit(id))}
            onCreate={() => navigate(paths.unitNew())}
          />
        </Suspense>
      </GlobalPageLayout>
    );
  }

  if (pathname === '/sidekicks') {
    return (
      <GlobalPageLayout title={t('globalPages.titles.sidekicks')}>
        <Suspense fallback={<LoadingFallback />}>
          <ReadScopeGate>
            <Sidekicks
              onOpenSidekick={(name) => navigate(paths.sidekickEdit(name))}
              onCreate={() => navigate(paths.sidekickNew())}
            />
          </ReadScopeGate>
        </Suspense>
      </GlobalPageLayout>
    );
  }

  if (pathname === '/sidekicks/new') {
    return (
      <GlobalPageLayout title={t('globalPages.titles.sidekickNew')}>
        <Suspense fallback={<LoadingFallback />}>
          <ReadScopeGate>
            <SidekickFormView
              mode="create"
              onSaved={() => navigate(paths.sidekicks())}
              onCancel={() => navigate(paths.sidekicks())}
              backLabel={t('globalPages.titles.sidekicks')}
              onBack={() => navigate(paths.sidekicks())}
            />
          </ReadScopeGate>
        </Suspense>
      </GlobalPageLayout>
    );
  }

  const sidekickMatch = matchSidekickEditPath(pathname);
  if (sidekickMatch) {
    return (
      <GlobalPageLayout title={t('globalPages.titles.sidekickEdit', { name: sidekickMatch.name })}>
        <Suspense fallback={<LoadingFallback />}>
          <ReadScopeGate>
            <SidekickFormView
              mode="edit"
              sidekickName={sidekickMatch.name}
              onSaved={() => navigate(paths.sidekicks())}
              onCancel={() => navigate(paths.sidekicks())}
              backLabel={t('globalPages.titles.sidekicks')}
              onBack={() => navigate(paths.sidekicks())}
            />
          </ReadScopeGate>
        </Suspense>
      </GlobalPageLayout>
    );
  }

  const serverMatch = matchServerPath(pathname);
  if (serverMatch) {
    return (
      <GlobalPageLayout
        title={serverMatch.name}
        backLabel={t('globalPages.serversList')}
        onBack={() => navigate(paths.servers())}
      >
        <Suspense fallback={<LoadingFallback />}>
          {serverMatch.section === 'setup' || serverMatch.section === 'danger'
            ? <ReadScopeGate><ServerDetailPage serverName={serverMatch.name} section={serverMatch.section} /></ReadScopeGate>
            : <ServerDetailPage serverName={serverMatch.name} section={serverMatch.section} />}
        </Suspense>
      </GlobalPageLayout>
    );
  }

  if (pathname === '/servers') {
    return (
      <GlobalPageLayout title={t('globalPages.titles.servers')}>
        <Suspense fallback={<LoadingFallback />}>
          <ServersListPage />
        </Suspense>
      </GlobalPageLayout>
    );
  }

  if (pathname === '/projects') {
    return (
      <GlobalPageLayout title={t('globalPages.titles.projects')}>
        <Suspense fallback={<LoadingFallback />}>
          <ProjectsPanel
            onCreateProject={() => navigate(paths.projectNew())}
            onSelectProject={isNextFrame ? (projectId) => openTab('project', { projectId }, { focus: true }) : undefined}
            onSelectAll={isNextFrame ? () => openTab('project', {}, { focus: true }) : undefined}
          />
        </Suspense>
      </GlobalPageLayout>
    );
  }

  if (pathname === '/projects/new') {
    return (
      <GlobalPageLayout title={t('globalPages.titles.projectNew')}>
        <Suspense fallback={<LoadingFallback />}>
          <ReadScopeGate>
            <ProjectFormView
              onSaved={() => navigate(paths.projects())}
              onCancel={() => navigate(paths.projects())}
              backLabel={t('globalPages.titles.projects')}
              onBack={() => navigate(paths.projects())}
            />
          </ReadScopeGate>
        </Suspense>
      </GlobalPageLayout>
    );
  }

  return null;
}
