import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { readRoute } from '../../../../api/readRoute';
import { useSeenAgain } from '../../../../hooks/useSeenAgain';
import { paths } from '../../../../paths';
import ReadScopeGate from '../../../ReadScopeGate';
import { LoadBoundary } from '../../../settings/wiki/LoadBoundary';
import { useLoad } from '../../../settings/wiki/useLoad';
import SkillDetail from '../../../skills/SkillDetail';
import SkillList from '../../../skills/SkillList';
import { Button } from '../../../ui/Button';
import { EmptyState } from '../../../ui/EmptyState';
import { Icon } from '../../../ui/Icon';
import ListDetail from './ListDetail';
import type { ProjectSectionProps } from './projectSections';

export default function ProjectSkills(props: ProjectSectionProps) {
  return (
    <ReadScopeGate>
      <Skills {...props} />
    </ReadScopeGate>
  );
}

function Skills({ data, isVisible, setData }: ProjectSectionProps) {
  const { t } = useTranslation('workspace');
  const navigate = useNavigate();
  const skills = useLoad(() => readRoute('GET /api/sidekicks'), 'skills', { keep: true });
  useSeenAgain(isVisible, skills.reload);
  const selected = data.skills?.name;
  const close = () => setData({ skills: {} });

  return (
    <ListDetail
      selected={selected}
      isVisible={isVisible}
      backLabel={t('projectTab.sections.skills')}
      onBack={close}
      list={(
        <>
          <div className="list-detail-head">
            <Button size="sm" onClick={() => navigate(paths.sidekickNew())}>
              <Icon name="plus" size={14} />
              {t('projectTab.skills.add')}
            </Button>
          </div>
          <LoadBoundary loaded={skills}>
            {(all) => <SkillList skills={all} selected={selected} onPick={(name) => setData({ skills: { name } })} />}
          </LoadBoundary>
        </>
      )}
      detail={selected === undefined ? <EmptyState title={t('projectTab.skills.choose')} /> : (
        <SkillDetail key={selected} name={selected} projectId={data.projectId} isVisible={isVisible} onClose={close} />
      )}
    />
  );
}
