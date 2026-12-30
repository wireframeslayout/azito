import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useConfirm } from '../../../hooks/useConfirm';
import Modal from '../../Modal';
import { Button, Notice } from '../../ui';
import ExecutionProfileFields, { type Definitions } from './ExecutionProfileFields';
import StaleComparison from './StaleComparison';
import { useProfileForm, type ProfileFormOptions } from './useProfileForm';

interface ExecutionProfileDialogProps extends Omit<ProfileFormOptions, 'modelsOf' | 'modelTyped'> {
  definitions: Definitions;
  onClose: () => void;
}

export default function ExecutionProfileDialog({ definitions, onClose, ...options }: ExecutionProfileDialogProps) {
  const { t } = useTranslation(['settings', 'common']);
  const confirm = useConfirm();
  const form = useProfileForm({
    ...options,
    modelsOf: (harness) => definitions.agents.find((agent) => agent.type === harness)?.models ?? [],
    modelTyped: definitions.error !== null,
  });
  const { status, saving } = form;
  const body = useRef<HTMLDivElement>(null);

  // What the hub said may be above or below what is in view in a dialog that scrolls.
  useEffect(() => {
    if (form.answers === 0) return;
    // In this order: another notice may stand above what has just been said.
    const said = ['[data-outcome]', '[aria-invalid="true"]', '[role="alert"]'].map((s) => body.current?.querySelector(s)).find(Boolean);
    said?.scrollIntoView?.({ block: status.kind === 'stale' ? 'start' : 'nearest' });
  }, [form.answers]);

  const close = async () => {
    if (form.dirty && !await confirm({
      title: t('executionProfiles.discardTitle'),
      message: t('executionProfiles.discardMessage'),
      confirmLabel: t('executionProfiles.discard'),
      danger: true,
    })) return;
    onClose();
  };

  return (
    <Modal
      title={t(form.creating ? 'executionProfiles.addTitle' : 'executionProfiles.editTitle')}
      open
      onClose={() => void close()}
      busy={saving}
      holdOnBack={form.dirty}
      maxWidth={520}
      actions={(status.kind === 'editing' || status.kind === 'unknown') && (
        <Button variant="primary" onClick={() => void form.save()} loading={saving} loadingLabel={t('common:actions.saving')} disabled={form.blocked}>
          {t('common:actions.save')}
        </Button>
      )}
    >
      <div ref={body}>
        <ExecutionProfileFields
          draft={form.draft}
          nameFixed={!form.creating}
          definitions={definitions}
          droppedModel={form.dropped}
          errors={form.errors}
          version={form.version}
          onChange={form.change}
          onModel={form.chooseModel}
          onModelValidity={form.setModelValid}
        />
        <div aria-live="polite" data-outcome={status.kind === 'unknown' || status.kind === 'gone' || (status.kind === 'editing' && status.message) ? true : undefined}>
          {status.kind === 'editing' && status.message && <Notice tone="danger" role="alert">{status.message}</Notice>}
          {status.kind === 'unknown' && (
            <Notice tone="warning" sub={status.message}
              action={<Button type="button" size="sm" onClick={() => void form.check()} loading={saving}>{t('executionProfiles.reload')}</Button>}>
              {t('executionProfiles.unknown')}
            </Notice>
          )}
          {status.kind === 'gone' && (
            <Notice tone="warning" action={<Button type="button" size="sm" onClick={form.createInstead}>{t('executionProfiles.createInstead')}</Button>}>
              {t('executionProfiles.gone')}
            </Notice>
          )}
        </div>
        {status.kind === 'stale' && (
          <StaleComparison current={status.current} mine={status.mine} saving={form.draft} busy={saving} useMineDisabled={form.blocked}
            onUseCurrent={form.useCurrent} onUseMine={() => void form.save()} />
        )}
      </div>
    </Modal>
  );
}
