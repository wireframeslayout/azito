import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useAgentDefinitions } from '../../hooks/useAgentDefinitions';
import FormField from '../FormField';
import { FormSelect, ModelSelect } from '../ui';
import PermissionModeField from './PermissionModeField';
import { EFFORTS, type Effort, type PermissionMode } from './sessionTypes';

export interface AgentSettings {
  /** '' means the harness's own default. */
  model: string;
  effort: Effort | '';
  permissionMode: PermissionMode;
}

/** How the agent runs: for a new conversation and for changing one. */
export default function AgentSettingsFields({ value, onChange }: FieldsProps) {
  return (
    <>
      <ModelEffortFields value={value} onChange={onChange} />
      <PermissionModeField value={value.permissionMode} onChange={(permissionMode) => onChange({ ...value, permissionMode })} />
    </>
  );
}

interface FieldsProps {
  value: AgentSettings;
  onChange: (value: AgentSettings) => void;
}

export function ModelEffortFields({ value, onChange }: FieldsProps) {
  const { t } = useTranslation('chat');
  const { agents } = useAgentDefinitions('worker');
  return (
    <>
      <FormField label={t('model')}>
        <ModelSelect placeholder={t('default')} models={agents.find((agent) => agent.type === 'claude')?.models ?? []} value={value.model} onChange={(model) => onChange({ ...value, model })} />
      </FormField>
      <EffortField value={value.effort} onChange={(effort) => onChange({ ...value, effort })} />
    </>
  );
}

export function EffortField({ value, onChange, readOnly }: { value: Effort | ''; onChange: (value: Effort | '') => void; readOnly?: boolean }) {
  const { t } = useTranslation('chat');
  const effortId = useId();
  return (
    <FormField label={t('effort')} htmlFor={effortId}>
      <FormSelect id={effortId} value={value} aria-disabled={readOnly || undefined} onChange={(e) => onChange(e.target.value as Effort | '')}>
        <option value="">{t('default')}</option>
        {EFFORTS.map((effort) => <option key={effort} value={effort}>{effort}</option>)}
      </FormSelect>
    </FormField>
  );
}
