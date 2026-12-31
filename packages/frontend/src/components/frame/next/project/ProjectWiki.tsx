import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { usePressedTarget } from '../../../../hooks/usePressedTarget';
import { paths } from '../../../../paths';
import ReadScopeGate from '../../../ReadScopeGate';
import WikiSection, { type WikiSelection } from '../../../settings/wiki/WikiSection';
import type { PageRef } from '../../../settings/wiki/wikiTypes';
import type { ProjectWikiData } from '../tabs/tabTypes';
import type { ProjectSectionProps } from './projectSections';

export default function ProjectWiki(props: ProjectSectionProps) {
  return (
    <ReadScopeGate>
      <Wiki {...props} />
    </ReadScopeGate>
  );
}

function pageOf(saved: NonNullable<ProjectWikiData['page']>): PageRef {
  return {
    pageId: saved.pageId,
    scope: saved.projectId === undefined ? { type: 'global' } : { type: 'project', projectId: saved.projectId },
  };
}

function savedOf({ view, scope, page, proposalId }: WikiSelection): ProjectWikiData {
  return {
    ...(view !== 'settings' && { view }),
    scope,
    ...(page && { page: { pageId: page.pageId, ...(page.scope.type === 'project' && { projectId: page.scope.projectId }) } }),
    ...(proposalId !== null && { proposalId }),
  };
}

function Wiki({ data, isVisible, setData, setDirty }: ProjectSectionProps) {
  const { t } = useTranslation('workspace');
  const navigate = useNavigate();
  const pressed = usePressedTarget();
  const saved = data.wiki;
  const selection: WikiSelection = {
    view: saved?.view ?? 'pages',
    scope: saved?.scope ?? (data.projectId === undefined ? 'global' : `${data.projectId}`),
    page: saved?.page ? pageOf(saved.page) : null,
    proposalId: saved?.proposalId ?? null,
  };
  const select = (next: WikiSelection) => setData({ wiki: savedOf(next) });

  return (
    <div className="project-wiki" {...pressed}>
      <div className="project-wiki-column">
        <WikiSection
          selection={selection}
          onSelectionChange={select}
          onOpenSettings={() => navigate(paths.settings('wiki'))}
          onDirtyChange={(dirty) => setDirty(dirty, dirty ? [t('projectTab.sections.wiki')] : undefined)}
          isVisible={isVisible}
          closesOnBack
        />
      </div>
    </div>
  );
}
