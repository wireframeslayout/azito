import type { ApiError, RouteResponse } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { callApiWithStatus } from '../../../api/contractClient';
import { readRoute } from '../../../api/readRoute';
import { useSeenAgain } from '../../../hooks/useSeenAgain';
import { paths } from '../../../paths';
import { LoadBoundary } from '../../settings/wiki/LoadBoundary';
import { useLoad } from '../../settings/wiki/useLoad';
import { Button } from '../../ui/Button';
import { EmptyState } from '../../ui/EmptyState';
import { Notice } from '../../ui/Notice';
import { VisibleText } from '../../ui/VisibleText';
import DefinitionStepList, { type KnownNames } from './DefinitionStepList';
import { projectQuery } from './useDefinitions';
import { LayerChips } from './WorkflowList';
import './definitions.css';

type Found = RouteResponse<'GET /api/workflows/:name'>;
type Answer = { kind: 'found'; found: Found } | { kind: 'missing' } | { kind: 'broken'; reason: string };

async function readDefinition(name: string, projectId: number | undefined): Promise<Answer> {
  const { status, body } = await callApiWithStatus('GET /api/workflows/:name', { params: { name }, query: projectQuery(projectId) });
  if (status === 200) return { kind: 'found', found: body as Found };
  if (status === 404) return { kind: 'missing' };
  const { error } = body as ApiError;
  if (status === 409) return { kind: 'broken', reason: error };
  throw new Error(error);
}

interface WorkflowDetailProps {
  name: string;
  /** Absent for all projects: a run needs one, and nothing is started from there. */
  projectId: number | undefined;
  isVisible: boolean;
  onStart: (() => void) | null;
  onAutomate: (() => void) | null;
  onClose: () => void;
}

export default function WorkflowDetail({ name, projectId, isVisible, onStart, onAutomate, onClose }: WorkflowDetailProps) {
  const { t } = useTranslation(['workspace', 'automations']);
  const navigate = useNavigate();
  const loaded = useLoad(() => readDefinition(name, projectId), `${projectId}/${name}`);
  const skills = useLoad(async () => new Set((await readRoute('GET /api/sidekicks')).map((skill) => skill.name)), 'skills', { keep: true });
  // Only the names are kept: a profile's arguments may hold a secret.
  const profiles = useLoad(async () => new Set((await readRoute('GET /api/execution-profiles')).map((profile) => profile.name)), 'profiles', { keep: true });
  useSeenAgain(isVisible, () => {
    loaded.reload();
    skills.reload();
    profiles.reload();
  });
  const known: KnownNames = { skills: skills.data, profiles: profiles.data };
  const failed = [skills, profiles].filter((names) => names.error !== null);

  return (
    <LoadBoundary loaded={loaded}>
      {(answer) => {
        if (answer.kind === 'missing') {
          return <EmptyState title={t('projectTab.definitions.notFound')} action={<Button onClick={onClose}>{t('projectTab.definitions.toList')}</Button>} />;
        }
        if (answer.kind === 'broken') {
          return <Notice tone="danger" role="alert" sub={<VisibleText text={answer.reason} />}>{t('projectTab.definitions.broken')}</Notice>;
        }
        const { workflow: definition, raw } = answer.found;
        const { workflow } = definition;
        return (
          <article className="definition-detail">
            <h3 className="definition-title"><VisibleText text={workflow.label || workflow.name} /></h3>
            <p className="definition-meta"><span>{workflow.name}</span><LayerChips definition={definition} /></p>
            {workflow.description !== undefined && <p className="definition-meta"><VisibleText text={workflow.description} /></p>}
            {!workflow.standalone ? <p className="definition-meta">{t('projectTab.definitions.usedByOthersOnly')}</p>
              : onStart
                ? (
                  <div className="definition-actions">
                    <Button variant="primary" size="sm" onClick={onStart}>{t('projectTab.definitions.start')}</Button>
                    {onAutomate && <Button size="sm" onClick={onAutomate}>{t('automations:entry.create')}</Button>}
                  </div>
                )
                : <p className="definition-meta">{t('projectTab.definitions.startFromProject')}</p>}
            {failed.map((names, index) => (
              <Notice key={index} tone="warning" role="alert" action={<Button size="sm" onClick={names.reload}>{t('projectTab.definitions.retry')}</Button>}>
                {t('projectTab.definitions.namesUnknown', { error: names.error })}
              </Notice>
            ))}
            <DefinitionStepList steps={workflow.steps} known={known} onOpenProfiles={() => navigate(paths.settings('execution-profiles'))} />
            <h4 className="definition-heading">{t('projectTab.definitions.location')}</h4>
            <p className="definition-meta"><VisibleText text={definition.source} /></p>
            <h4 className="definition-heading">{t('projectTab.definitions.source')}</h4>
            <pre className="definition-source" tabIndex={0} aria-label={t('projectTab.definitions.source')}><VisibleText text={raw} /></pre>
          </article>
        );
      }}
    </LoadBoundary>
  );
}
