import type { ApiError, RouteResponse } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { callApiWithStatus } from '../../api/contractClient';
import { useSeenAgain } from '../../hooks/useSeenAgain';
import { paths } from '../../paths';
import { LoadBoundary } from '../settings/wiki/LoadBoundary';
import { useLoad } from '../settings/wiki/useLoad';
import { WikiMarkdown } from '../settings/wiki/WikiMarkdown';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { VisibleText } from '../ui/VisibleText';
import { useDefinitions } from '../workflows/definitions/useDefinitions';
import { SkillChips } from './SkillList';
import { skillUses } from './skillUses';
import '../workflows/definitions/definitions.css';

type Found = Extract<RouteResponse<'GET /api/sidekicks/:name'>, { body: string }>;

async function readSkill(name: string): Promise<{ skill: Found | null }> {
  const { status, body } = await callApiWithStatus('GET /api/sidekicks/:name', { params: { name } });
  if (status === 200) return { skill: body as Found };
  if (status === 404) return { skill: null };
  throw new Error((body as ApiError).error);
}

function Uses({ name, projectId, isVisible }: { name: string; projectId: number | undefined; isVisible: boolean }) {
  const { t } = useTranslation('workspace');
  const definitions = useDefinitions(projectId);
  useSeenAgain(isVisible, definitions.reload);
  return (
    <>
      <h4 className="definition-heading">{t('projectTab.skills.uses')}</h4>
      {projectId === undefined && <p className="definition-meta">{t('projectTab.skills.usesShared')}</p>}
      <LoadBoundary loaded={definitions}>
        {({ workflows, problems }) => {
          const uses = skillUses(workflows, name);
          return (
            <>
              {/* What a broken definition uses is not known: "none" is then not the whole answer. */}
              {problems.length > 0 && <p className="definition-meta">{t('projectTab.skills.usesBroken')}</p>}
              {uses.length === 0 && <p className="definition-meta">{t('projectTab.skills.unused')}</p>}
              <ul className="definition-problem-list">
                {uses.map((use) => (
                  <li key={use.workflow} className="definition-problem">
                    <span className="definition-step-name"><VisibleText text={use.label} /></span>
                    <p className="definition-meta"><VisibleText text={use.steps.join(', ')} /></p>
                  </li>
                ))}
              </ul>
            </>
          );
        }}
      </LoadBoundary>
    </>
  );
}

interface SkillDetailProps {
  name: string;
  projectId: number | undefined;
  isVisible: boolean;
  onClose: () => void;
}

export default function SkillDetail({ name, projectId, isVisible, onClose }: SkillDetailProps) {
  const { t } = useTranslation('workspace');
  const navigate = useNavigate();
  const loaded = useLoad(() => readSkill(name), name);
  useSeenAgain(isVisible, loaded.reload);

  return (
    <LoadBoundary loaded={loaded}>
      {({ skill }) => {
        if (!skill) return <EmptyState title={t('projectTab.skills.notFound')} action={<Button onClick={onClose}>{t('projectTab.definitions.toList')}</Button>} />;
        return (
          <article className="definition-detail">
            <h3 className="definition-title">{skill.name}</h3>
            <p className="definition-meta"><SkillChips skill={skill} /></p>
            <p className="definition-meta"><VisibleText text={skill.description} /></p>
            <div><Button size="sm" onClick={() => navigate(paths.sidekickEdit(skill.name))}>{t('projectTab.skills.edit')}</Button></div>
            <div className="wiki-card wiki-pad wiki-body"><WikiMarkdown content={skill.body} /></div>
            <Uses name={skill.name} projectId={projectId} isVisible={isVisible} />
          </article>
        );
      }}
    </LoadBoundary>
  );
}
