import type { RouteResponse } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { Chip } from '../ui/Chip';
import { EmptyState } from '../ui/EmptyState';
import { PickList } from '../ui/PickList';
import { VisibleText } from '../ui/VisibleText';

export type Skill = RouteResponse<'GET /api/sidekicks'>[number];

export function SkillChips({ skill }: { skill: Pick<Skill, 'layer' | 'overridesBuiltin' | 'tags'> }) {
  const { t } = useTranslation('workspace');
  return (
    <>
      <Chip>{t(skill.layer === 'builtin' ? 'projectTab.skills.builtin' : 'projectTab.skills.own')}</Chip>
      {skill.overridesBuiltin && <Chip tone="orange">{t('projectTab.skills.overrides')}</Chip>}
      {skill.tags.map((tag) => <Chip key={tag} tone="accent">{tag}</Chip>)}
    </>
  );
}

export default function SkillList({ skills, selected, onPick }: { skills: Skill[]; selected: string | undefined; onPick: (name: string) => void }) {
  const { t } = useTranslation('workspace');
  if (skills.length === 0) return <EmptyState title={t('projectTab.skills.empty')} />;
  const rows = skills.map((skill) => ({
    key: skill.name,
    title: skill.name,
    description: <VisibleText text={skill.description} oneLine />,
    chips: <SkillChips skill={skill} />,
  }));
  return <PickList rows={rows} selected={selected} onPick={onPick} goneLabel={t('projectTab.skills.gone')} />;
}
