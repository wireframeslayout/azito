import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useWorkspaceCatalog } from '../../../../hooks/useWorkspaceCatalog';
import { EmptyState, Notice } from '../../../ui';
import { SegmentedToggle } from '../../../ui/SegmentedToggle';
import type { ProjectSectionId, TabBodyProps, TabData } from '../tabs/tabTypes';
import { PROJECT_SECTIONS } from './projectSections';
import './projectTab.css';

/** A project, or all of them, with its sections. A section is drawn when first chosen and kept while the tab is open. */
export default function ProjectTab({ data, isVisible, open, setData, setDirty }: TabBodyProps<TabData['project']>) {
  const { t } = useTranslation('workspace');
  const { allProjects, projectsLoaded } = useWorkspaceCatalog();
  const { projectId } = data;
  const sections = PROJECT_SECTIONS.filter((section) => projectId !== undefined || section.ofAll);
  const selected = sections.find((section) => section.id === data.section) ?? sections[0];
  const gone = projectId !== undefined && projectsLoaded && !allProjects.some((project) => project.id === projectId);
  const [drawn, setDrawn] = useState<ReadonlySet<ProjectSectionId>>(() => new Set());
  if (!gone && !drawn.has(selected.id)) setDrawn(new Set(drawn).add(selected.id));
  const choose = (section: ProjectSectionId) => setData({ section });
  const isKept = (section: (typeof sections)[number]) => drawn.has(section.id) && (!gone || section.keepsWhenGone);

  return (
    <div className="project-tab">
      {sections.length > 1 && (
        <div className="project-sections">
          <SegmentedToggle
            ariaLabel={t('projectTab.sectionsLabel')}
            options={sections.map((section) => ({ value: section.id, label: t(section.labelKey), icon: section.icon }))}
            value={selected.id}
            onChange={choose}
          />
        </div>
      )}
      {gone && isKept(selected) && <Notice tone="warning" role="alert" style={{ margin: 'var(--space-2)', flexShrink: 0 }}>{t('projectTab.notFound')}</Notice>}
      <div className="project-body">
        {sections.map((section) => {
          const isShown = section === selected;
          if (!isKept(section)) return isShown && gone ? <EmptyState key={section.id} title={t('projectTab.notFound')} /> : null;
          const { Body } = section;
          return (
            <div key={section.id} className={isShown ? 'project-section' : 'project-section is-away'} inert={!isShown}>
              <Body
                data={data}
                isVisible={isVisible && isShown}
                open={open}
                setData={setData}
                setDirty={setDirty}
                onSettings={() => choose('settings')}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
