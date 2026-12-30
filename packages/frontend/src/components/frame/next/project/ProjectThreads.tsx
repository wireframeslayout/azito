import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import ReadScopeGate from '../../../ReadScopeGate';
import ThreadTree from '../../../threads/ThreadTree';
import { Button } from '../../../ui/Button';
import { Icon } from '../../../ui/Icon';
import type { ProjectSectionProps } from './projectSections';

/** The threads of the project, or those of no project, as the sidebar lists them. */
export default function ProjectThreads({ data, open }: ProjectSectionProps) {
  const { t } = useTranslation('workspace');
  const archive = useRef<HTMLDivElement>(null);
  return (
    <ReadScopeGate>
      <div className="project-threads">
        <div ref={archive} className="project-threads-head">
          <Button size="sm" onClick={() => open('thread-archive', {})}>
            <Icon name="archive" size={14} />
            {t('frame.next.threads.viewArchive')}
          </Button>
        </div>
        <div className="project-threads-list">
          <ThreadTree projectId={data.projectId ?? null} fallbackFocus={() => archive.current!.querySelector('button')} />
        </div>
      </div>
    </ReadScopeGate>
  );
}
