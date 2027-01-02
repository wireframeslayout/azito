import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useWorkspaceCatalog } from '../../../../hooks/useWorkspaceCatalog';
import { EmptyState, Notice } from '../../../ui';
import { SegmentedToggle } from '../../../ui/SegmentedToggle';
import { focusWhenUsable } from '../tabs/focusWhenUsable';
import type { ProjectSectionId, TabBodyProps, TabData } from '../tabs/tabTypes';
import { PROJECT_SECTIONS } from './projectSections';
import './projectTab.css';

/** A project, or all of them, with its sections. A section is drawn when first chosen and kept while the tab is open. */
export default function ProjectTab({ data, isVisible, open, setData, setDirty }: TabBodyProps<TabData['project']>) {
  const { t } = useTranslation('workspace');
  const { allProjects, projectsLoaded } = useWorkspaceCatalog();
  const { projectId } = data;
  const sections = PROJECT_SECTIONS.filter((section) => projectId !== undefined || section.ofAll);
  const selected = sections.find((section) => section.id === data.section)
    ?? sections.find((section) => section.startOf === (projectId === undefined ? 'all' : 'project'))!;
  const gone = projectId !== undefined && projectsLoaded && !allProjects.some((project) => project.id === projectId);
  const [drawn, setDrawn] = useState<ReadonlySet<ProjectSectionId>>(() => new Set());
  if (!gone && !drawn.has(selected.id)) setDrawn(new Set(drawn).add(selected.id));
  const bar = useRef<HTMLDivElement>(null);
  // The row scrolls sideways where it does not fit: the chosen one is kept in it.
  useLayoutEffect(() => {
    const row = bar.current;
    const button = row?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (!row || !button) return;
    const { left, right } = row.getBoundingClientRect();
    const own = button.getBoundingClientRect();
    if (own.left < left) row.scrollLeft -= left - own.left;
    else if (own.right > right) row.scrollLeft += own.right - right;
  }, [selected.id, isVisible]);
  // What each section would lose: the tab has one mark for all of them.
  const unsaved = useRef(new Map<ProjectSectionId, readonly string[]>());
  const setDirtyOf = (section: ProjectSectionId) => (dirty: boolean, names?: readonly string[]) => {
    if (dirty) unsaved.current.set(section, names ?? []);
    else unsaved.current.delete(section);
    const all = [...unsaved.current.values()].flat();
    setDirty(unsaved.current.size > 0, all.length > 0 ? all : undefined);
  };
  const choose = (section: ProjectSectionId) => setData({ section });
  const goToSettings = () => {
    choose('settings');
    // What was pressed goes away with its section: the keyboard goes to the button of the one chosen.
    const at = sections.findIndex((section) => section.id === 'settings');
    focusWhenUsable(() => bar.current?.querySelectorAll<HTMLElement>('[role="tab"]')[at]);
  };
  const isKept = (section: (typeof sections)[number]) => drawn.has(section.id) && (!gone || section.keepsWhenGone);

  return (
    <div className="project-tab">
      <div ref={bar} className="project-sections">
        <SegmentedToggle
          appearance="underline"
          ariaLabel={t('projectTab.sectionsLabel')}
          options={sections.map((section) => ({ value: section.id, label: t(section.labelKey), icon: section.icon }))}
          value={selected.id}
          onChange={choose}
        />
      </div>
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
                setDirty={setDirtyOf(section.id)}
                onSettings={goToSettings}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
