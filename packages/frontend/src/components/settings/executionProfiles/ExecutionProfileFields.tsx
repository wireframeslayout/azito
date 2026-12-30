import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { useAgentDefinitions } from '../../../hooks/useAgentDefinitions';
import { EffortField } from '../../chat/AgentSettingsFields';
import PermissionModeField from '../../chat/PermissionModeField';
import FormField from '../../FormField';
import { Button, FormInput, FormSelect, ModelSelect, Notice, StringListField } from '../../ui';
import { modelFor, usableInWorkflows, type Harness, type ModelChoice, type ProfileDraft } from './profileDraft';
import '../../chat/chat.css';

export type Definitions = ReturnType<typeof useAgentDefinitions>;
export type FieldErrors = Partial<Record<'name' | 'label' | 'model' | 'extraArgs', string>>;

interface FieldsProps {
  draft: ProfileDraft;
  /** The name of a profile that exists cannot be changed. */
  nameFixed: boolean;
  definitions: Definitions;
  /** The model that was dropped, until something is chosen in its place. */
  droppedModel: string | null;
  errors: FieldErrors;
  /** Counts the times the values were replaced from outside, to start the inputs over. */
  version: number;
  onChange: (patch: Partial<ProfileDraft>) => void;
  onModel: (choice: ModelChoice) => void;
  onModelValidity: (valid: boolean) => void;
}

function HarnessAndModel({ draft, definitions, droppedModel, errors, version, onChange, onModel, onModelValidity }: Omit<FieldsProps, 'nameFixed'>) {
  const { t } = useTranslation(['settings', 'chat']);
  const harnessId = useId();
  const modelId = useId();
  const { agents, loading, error, refresh } = definitions;
  const launchable = agents.filter((agent) => agent.launchable);
  const labelOf = (harness: string) => agents.find((agent) => agent.type === harness)?.label ?? harness;
  const modelsOf = (harness: string) => agents.find((agent) => agent.type === harness)?.models ?? [];
  const modelError = errors.model ?? (droppedModel ? t('executionProfiles.modelUnusable', { model: droppedModel, harness: labelOf(draft.harness) }) : undefined);

  const changeHarness = (harness: Harness) => {
    onChange({ harness });
    onModel(modelFor(droppedModel ?? draft.model, modelsOf(harness)));
  };
  const changeModel = (model: string) => onModel({ model, dropped: null });

  return (
    <>
      <FormField label={t('executionProfiles.harness')} htmlFor={harnessId}>
        <FormSelect id={harnessId} value={draft.harness} onChange={(e) => changeHarness(e.target.value as Harness)}>
          {!launchable.some((agent) => agent.type === draft.harness) && <option value={draft.harness}>{draft.harness}</option>}
          {launchable.map((agent) => <option key={agent.type} value={agent.type}>{agent.label}</option>)}
        </FormSelect>
      </FormField>
      {!usableInWorkflows({ harness: draft.harness, extraArgs: [] }) && <Notice tone="warning" style={{ marginBottom: 'var(--space-3)' }}>{t('executionProfiles.notInWorkflows')}</Notice>}
      {error && (
        <Notice tone="danger" role="alert" style={{ marginBottom: 'var(--space-3)' }} sub={error}
          action={<Button type="button" size="sm" onClick={refresh}>{t('executionProfiles.retry')}</Button>}>
          {t('executionProfiles.definitionsFailed')}
        </Notice>
      )}
      <FormField label={t('executionProfiles.model')} htmlFor={modelId} error={modelError}>
        {error ? (
          <FormInput id={modelId} value={draft.model} maxLength={100} autoComplete="off" autoCapitalize="off" spellCheck={false}
            placeholder={t('executionProfiles.defaultValue')} onChange={(e) => changeModel(e.target.value)} />
        ) : (
          <ModelSelect key={`${draft.harness}:${version}`} id={modelId} placeholder={t('chat:default')} models={modelsOf(draft.harness)}
            value={draft.model} onChange={changeModel} onValidityChange={onModelValidity} disabled={loading} />
        )}
      </FormField>
      {droppedModel && (
        <div className="exec-profile-keep">
          <Button type="button" size="sm" onClick={() => changeModel('')}>{t('executionProfiles.keepDefaultModel')}</Button>
        </div>
      )}
    </>
  );
}

export default function ExecutionProfileFields(props: FieldsProps) {
  const { draft, nameFixed, errors, onChange } = props;
  const { t } = useTranslation('settings');
  const nameId = useId();
  const labelId = useId();
  return (
    <>
      <FormField label={t('executionProfiles.name')} htmlFor={nameId} error={errors.name}
        hint={t(nameFixed ? 'executionProfiles.nameFixed' : 'executionProfiles.nameHint')}>
        <FormInput id={nameId} value={draft.name} readOnly={nameFixed} maxLength={64} autoComplete="off" autoCapitalize="off" spellCheck={false}
          aria-invalid={errors.name ? true : undefined} aria-describedby={errors.name ? `${nameId}-error` : undefined}
          onChange={(e) => onChange({ name: e.target.value })} />
      </FormField>
      <FormField label={t('executionProfiles.label')} htmlFor={labelId} error={errors.label}>
        <FormInput id={labelId} value={draft.label} maxLength={200} autoComplete="off"
          aria-invalid={errors.label ? true : undefined} aria-describedby={errors.label ? `${labelId}-error` : undefined}
          onChange={(e) => onChange({ label: e.target.value })} />
      </FormField>
      <HarnessAndModel {...props} />
      <EffortField value={draft.effort} onChange={(effort) => onChange({ effort })} />
      <PermissionModeField value={draft.permissionMode} onChange={(permissionMode) => onChange({ permissionMode })} />
      <StringListField
        label={t('executionProfiles.args')}
        values={draft.extraArgs}
        onChange={(extraArgs) => onChange({ extraArgs })}
        maxItems={32}
        maxLength={1000}
        addLabel={t('executionProfiles.argAdd')}
        itemLabel={(number) => t('executionProfiles.argItem', { number })}
        removeLabel={(number) => t('executionProfiles.argRemove', { number })}
        hint={t('executionProfiles.argsHint')}
        error={errors.extraArgs}
      />
      {draft.extraArgs.some((arg) => arg.trim() !== '') && (
        <Notice tone="warning" style={{ marginBottom: 'var(--space-3)' }}>{t('executionProfiles.argsNotInWorkflows')}</Notice>
      )}
    </>
  );
}
