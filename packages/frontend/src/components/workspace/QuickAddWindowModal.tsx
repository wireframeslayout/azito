import { useCallback, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import Modal from '../Modal';
import FormField from '../FormField';
import DirectoryInput from '../DirectoryInput';
import { baseInputStyle, Button, ModelSelect } from '../ui';
import type { MuxDriverKind } from '@azito/shared';
import type { MuxKindSelectModel } from '../../lib/muxKindChoice';
import MuxKindField from './MuxKindField';
import AddWindowFailure from './AddWindowFailure';

interface QuickAddWindowModalProps {
  open: boolean;
  onClose: () => void;
  loading: boolean;
  /** Why the last try made no window. */
  error: string | null;
  onSubmit: () => void;
  serverName: string;
  agentLabel: string;
  showModel: boolean;
  workDir: string;
  onWorkDirChange: (dir: string) => void;
  agentModel: string;
  onAgentModelChange: (model: string) => void;
  workerModels: { id: string; label: string }[];
  workerType?: string;
  muxKind: MuxKindSelectModel | null;
  onMuxKindChange: (kind: MuxDriverKind) => void;
  /** Above the fields: where a caller that has not fixed the server lets it be chosen. */
  header?: ReactNode;
  /** In place of the title that names the server. */
  title?: string;
  submitDisabled?: boolean;
}

/**
 * ObjectsSidebar の claude/codex/terminal クイック追加アイコン用の最小限モーダル。
 * サーバー・エージェント種別は呼び出し時点で確定しているため、モデル選択と作業ディレクトリのみ入力させる。
 * 送信処理は useAddWindowModal の handleAddWindow ('new' モード) をそのまま利用する。
 */
export default function QuickAddWindowModal({
  open, onClose, loading, error, onSubmit,
  serverName, agentLabel, showModel,
  workDir, onWorkDirChange,
  agentModel, onAgentModelChange, workerModels,
  workerType,
  muxKind, onMuxKindChange,
  header, title, submitDisabled = false,
}: QuickAddWindowModalProps) {
  const { t } = useTranslation(['workspace', 'common']);
  const [modelInvalid, setModelInvalid] = useState(false);
  const handleModelValidityChange = useCallback((valid: boolean) => setModelInvalid(!valid), []);

  return (
    <Modal
      title={title ?? t('windows.quickAddTitle', { label: agentLabel, serverName })}
      open={open}
      onClose={onClose}
      maxWidth={400}
      actions={
        <Button variant="primary" onClick={onSubmit} loading={loading} disabled={modelInvalid || submitDisabled} loadingLabel={t('addWindow.adding')}>
          {t('addWindow.createAndAdd')}
        </Button>
      }
    >
      {header}
      <MuxKindField model={muxKind} onChange={onMuxKindChange} disabled={loading} />
      {serverName && (
        <FormField label={t('addWindow.workingDir')}>
          <DirectoryInput
            value={workDir}
            onChange={onWorkDirChange}
            serverName={serverName}
            placeholder={t('addWindow.workingDirPlaceholder')}
            style={baseInputStyle}
          />
        </FormField>
      )}
      {showModel && (
        <FormField label={t('addWindow.model')}>
          <ModelSelect
            models={workerModels}
            value={agentModel}
            onChange={onAgentModelChange}
            onValidityChange={handleModelValidityChange}
            placeholder={t('common:labels.default')}
            note={workerType === 'codex' ? t('common:modelSelect.codexVersionNote') : undefined}
          />
        </FormField>
      )}
      <AddWindowFailure reason={error} />
    </Modal>
  );
}
