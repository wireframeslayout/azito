import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import FormField from '../../FormField';
import { Button, FormSelect, FormTextarea, Notice, StringListField, TagChipInput, VisibleText } from '../../ui';
import type { AutomationDraft, AuthorRow } from './draft';
import { useOpenLabels, useRepositoryPublic, type ProjectDetail } from './useRepositoryFacts';

const REQUEST_MAX = 100_000;
const AUTHORS_MAX = 100;
const LABELS_MAX = 20;

interface FieldsProps {
  draft: AutomationDraft;
  onChange: (changed: Partial<AutomationDraft>) => void;
  errors: ReadonlyMap<string, string>;
}

export function RequestField({ draft, onChange, errors }: FieldsProps) {
  const { t } = useTranslation('automations');
  const id = useId();
  return (
    <FormField label={t('form.request')} htmlFor={id} error={errors.get('target.request')}>
      <FormTextarea id={id} rows={6} maxLength={REQUEST_MAX} value={draft.request} onChange={(event) => onChange({ request: event.target.value })} />
    </FormField>
  );
}

/** The repository's name as the provider says it. */
const repositoryName = (repository: ProjectDetail['repositories'][number]): string => (
  repository.owner && repository.repoName ? `${repository.owner}/${repository.repoName}` : repository.url ?? `#${repository.id}`
);

export function IssueFields({ draft, onChange, errors, project, onProjectSettings, onPublicWithoutLabel }: FieldsProps & {
  project: ProjectDetail;
  onProjectSettings: () => void;
  /** Told whether the chosen repository is public while no label is named: it cannot be saved like that. */
  onPublicWithoutLabel: boolean;
}) {
  const { t } = useTranslation('automations');
  const id = useId();
  const { repositories } = project;
  const chosen = repositories.find((repository) => repository.id === draft.repositoryId);
  const labels = useOpenLabels(project.id, chosen ? chosen.id : null);
  const visibility = useRepositoryPublic(project.id, chosen && draft.labels.length === 0 ? chosen.id : null);
  if (repositories.length === 0) {
    return <Notice tone="warning" action={<Button type="button" size="sm" onClick={onProjectSettings}>{t('form.missing.openRepositories')}</Button>}>{t('form.missing.repository')}</Notice>;
  }
  return (
    <>
      <FormField label={t('form.repository')} htmlFor={id} error={errors.get('target.repositoryId')}>
        <FormSelect id={id} value={draft.repositoryId ?? ''} onChange={(event) => onChange({ repositoryId: Number(event.target.value) })}>
          <option value="" disabled>{t('form.chooseRepository')}</option>
          {repositories.map((repository) => <option key={repository.id} value={repository.id}>{repositoryName(repository)}</option>)}
        </FormSelect>
      </FormField>
      <FormField label={t('form.labels')} error={errors.get('target.labels')}>
        <TagChipInput
          value={draft.labels}
          suggestions={draft.labels.length < LABELS_MAX ? labels : []}
          filterSuggestions
          validate={() => draft.labels.length < LABELS_MAX}
          onChange={(next) => onChange({ labels: next })}
          aria-label={t('form.labels')}
          placeholder={t('form.labelsPlaceholder')}
        />
        <p className="automation-meta">{t('form.labelsAll')}</p>
      </FormField>
      {draft.labels.length === 0 && onPublicWithoutLabel && <Notice tone="danger" role="alert">{t('form.publicNeedsLabel')}</Notice>}
      {draft.labels.length === 0 && chosen && visibility === null && <Notice tone="warning">{t('form.visibilityUnknown')}</Notice>}
      <StringListField<AuthorRow>
        label={t('form.authors.label')}
        rows={draft.authors}
        onChange={(authors) => onChange({ authors })}
        newRow={() => ({ value: '' })}
        maxItems={AUTHORS_MAX}
        maxLength={100}
        addLabel={t('form.authors.add')}
        itemLabel={(number) => t('form.authors.item', { number })}
        removeLabel={(number) => t('form.authors.remove', { number })}
        error={errors.get('target.allowedAuthors')}
      />
      <ul className="automation-notes">
        <li>{t('form.authors.none')}</li>
        <li>{t('form.authors.stolen')}</li>
        <li>{t('form.authors.stillAsked')}</li>
        {chosen?.provider === 'gitlab' && draft.authors.length > 0 && <li><VisibleText text={t('form.authors.gitlabMoves')} /></li>}
      </ul>
    </>
  );
}
