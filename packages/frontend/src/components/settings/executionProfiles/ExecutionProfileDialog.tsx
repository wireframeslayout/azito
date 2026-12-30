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

  // After an answer, and after a choice that takes its button away, the focus is put where the next step is.
  useEffect(() => {
    const { seq, to } = form.focus;
    if (seq === 0) return;
    // With no such thing, it is the first field the hub refused.
    const next = body.current?.querySelector<HTMLElement>(`[data-focus="${to}"]`) ?? body.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    next?.focus();
    next?.scrollIntoView?.({ block: status.kind === 'stale' ? 'start' : 'nearest' });
  }, [form.focus]);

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
        <Button variant="primary" onClick={() => void form.save()} aria-disabled={saving || undefined} disabled={form.blocked}>
          {t(saving ? 'common:actions.saving' : 'common:actions.save')}
        </Button>
      )}
    >
      <div ref={body} className={form.locked ? 'exec-profile-locked' : undefined} aria-busy={saving || undefined}>
        <ExecutionProfileFields
          draft={form.draft}
          nameFixed={!form.creating}
          definitions={definitions}
          droppedModel={form.dropped}
          errors={form.errors}
          version={form.version}
          locked={form.locked}
          onChange={form.change}
          onHarness={form.changeHarness}
          onModel={form.chooseModel}
          onModelValidity={form.setModelValid}
        />
        <div aria-live="polite">
          {status.kind === 'editing' && status.message && (
            <div data-focus="answer" tabIndex={-1}><Notice tone="danger">{status.message}</Notice></div>
          )}
          {status.kind === 'unknown' && (
            <Notice tone="warning" sub={status.message}
              action={(
                <Button type="button" size="sm" data-focus="answer" aria-disabled={saving || undefined} onClick={() => { if (!saving) void form.check(); }}>
                  {t('executionProfiles.reload')}
                </Button>
              )}>
              {t('executionProfiles.unknown')}
            </Notice>
          )}
          {status.kind === 'gone' && (
            <Notice tone="warning" action={<Button type="button" size="sm" data-focus="answer" onClick={form.createInstead}>{t('executionProfiles.createInstead')}</Button>}>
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
