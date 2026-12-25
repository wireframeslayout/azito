import { useTranslation } from 'react-i18next';
import { Chip } from '../../ui';
import type { Project, WikiScope } from './wikiTypes';

export function useScopeLabel(projects: Project[]): (scope: WikiScope) => string {
  const { t } = useTranslation('wiki');
  return (scope) => (scope.type === 'global'
    ? t('scope.global')
    : projects.find((p) => p.id === scope.projectId)?.name ?? `#${scope.projectId}`);
}

export function ScopeChip({ scope, projects }: { scope: WikiScope; projects: Project[] }) {
  const label = useScopeLabel(projects);
  return <Chip maxWidth={160}>{label(scope)}</Chip>;
}
