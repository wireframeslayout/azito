import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../../api/contractClient';
import { useAgentDefinitions } from '../../../hooks/useAgentDefinitions';
import { useConfirm } from '../../../hooks/useConfirm';
import { useHeldStill } from '../../../hooks/useHeldStill';
import { useKeptPlaces } from '../../../hooks/useKeptPlaces';
import { pressValue, usePressGuard } from '../../../hooks/usePressGuard';
import { useToast } from '../../../hooks/useToast';
import { outcomeOf } from '../../../lib/requestOutcome';
import { Badge, Button, EmptyState, IconButton, ListRow, ListRowGroup, LoadingState, Notice } from '../../ui';
import { Icon } from '../../ui/Icon';
import ExecutionProfileDialog from './ExecutionProfileDialog';
import type { Definitions } from './ExecutionProfileFields';
import { blankDraft, draftOf, usableInWorkflows, type ExecutionProfile, type ProfileDraft } from './profileDraft';
import { useExecutionProfiles } from './useExecutionProfiles';
import './executionProfiles.css';

interface Editing {
  profile: ExecutionProfile | null;
  initial: ProfileDraft;
}

interface RowProps {
  profile: ExecutionProfile;
  gone: boolean;
  definitions: Definitions;
  onEdit: () => void;
  onDelete: () => void;
}

function ProfileRow({ profile, gone, definitions, onEdit, onDelete }: RowProps) {
  const { t } = useTranslation(['settings', 'chat']);
  const agent = definitions.agents.find((a) => a.type === profile.harness);
  const model = agent?.models.find((m) => m.id === profile.model)?.label ?? profile.model ?? t('executionProfiles.defaultValue');
  const rowKey = String(profile.id);
  return (
    <ListRow
      title={profile.label}
      description={profile.name}
      disabled={gone}
      onClick={onEdit}
      ariaLabel={t('executionProfiles.editLabel', { name: profile.label })}
      buttonProps={{ 'data-press': pressValue('edit', rowKey) }}
      chips={(
        <>
          <Badge>{agent?.label ?? profile.harness}</Badge>
          <Badge>{t('executionProfiles.modelValue', { value: model })}</Badge>
          <Badge>{t('executionProfiles.effortValue', { value: profile.effort ?? t('executionProfiles.defaultValue') })}</Badge>
          <Badge tone={profile.permissionMode === 'bypassPermissions' ? 'orange' : 'neutral'}>{t(`chat:permission.${profile.permissionMode}`)}</Badge>
          {profile.extraArgs.length > 0 && <Badge>{t('executionProfiles.argsCount', { count: profile.extraArgs.length })}</Badge>}
          {!usableInWorkflows(profile) && <Badge tone="orange">{t('executionProfiles.notInWorkflows')}</Badge>}
          {gone && <Badge tone="red">{t('executionProfiles.alreadyGone')}</Badge>}
        </>
      )}
      rightActions={gone ? undefined : (
        <IconButton title={t('executionProfiles.deleteLabel', { name: profile.label })} aria-label={t('executionProfiles.deleteLabel', { name: profile.label })}
          data-press={pressValue('delete', rowKey)} onClick={onDelete}>
          <Icon name="trash" size={16} />
        </IconButton>
      )}
    />
  );
}

/** Settings → Execution profiles. */
export default function ExecutionProfilesSection() {
  const { t } = useTranslation(['settings', 'common']);
  const { profiles, error, reload } = useExecutionProfiles();
  const definitions = useAgentDefinitions('worker');
  const confirm = useConfirm();
  const { showToast } = useToast();
  const [editing, setEditing] = useState<Editing | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const { still, handlers } = useHeldStill();
  // A row may have moved when the click comes: it is not taken then.
  const guard = usePressGuard(() => {});
  const groups = useMemo(() => [{ id: 'profiles', rows: (profiles ?? []).map((profile) => ({ key: String(profile.id), gone: false, profile })) }], [profiles]);
  const rows = useKeptPlaces(groups, still, 'profiles')[0]?.rows ?? [];

  /** What opened a dialog or a question may be gone by now: the focus is not left on nothing. */
  const keepFocus = () => setTimeout(() => { if (document.activeElement === document.body) addButton.current?.focus(); });

  const closeDialog = () => {
    setEditing(null);
    keepFocus();
  };
  const saved = async () => {
    setEditing(null);
    // What opened the dialog may go with the new list (the button of the empty list).
    await reload();
    keepFocus();
  };

  const remove = async (profile: ExecutionProfile) => {
    if (!await confirm({
      title: t('executionProfiles.deleteTitle', { name: profile.label }),
      message: t('executionProfiles.runningNote'),
      danger: true,
    })) return;
    const outcome = await outcomeOf<unknown>(callApiWithStatus('DELETE /api/execution-profiles/:name', { params: { name: profile.name } }));
    if (outcome.kind === 'ok') showToast(t('executionProfiles.deleted'));
    else if (outcome.kind === 'unknown') showToast(t('executionProfiles.deleteUnknown'), { error: true });
    else if ((outcome.body as { code?: string }).code === 'not_found') showToast(t('executionProfiles.alreadyGone'), { error: true });
    else return showToast(t('common:errors.deleteFailed', { error: outcome.reason }), { error: true });
    // The row goes with its delete button; a dialog opened meanwhile keeps the focus it has.
    const focused = document.activeElement;
    if (focused === document.body || focused?.getAttribute('data-press') === pressValue('delete', String(profile.id))) addButton.current?.focus();
    await reload();
  };

  const add = (initial: ProfileDraft) => setEditing({ profile: null, initial });

  let body;
  if (profiles === null) {
    body = error ? null : <LoadingState />;
  } else if (rows.length === 0) {
    body = (
      <EmptyState
        title={t('executionProfiles.empty')}
        description={t('executionProfiles.emptyDescription')}
        action={(
          <Button variant="primary" onClick={() => add({ ...blankDraft(), name: 'default', label: t('executionProfiles.firstLabel') })}>
            {t('executionProfiles.createFirst')}
          </Button>
        )}
      />
    );
  } else {
    body = (
      <div aria-label={t('executionProfiles.list')} role="region" {...guard.handlers}>
        <div {...handlers}>
          <ListRowGroup>
            {rows.map(({ key, gone, profile }) => (
              <ProfileRow key={key} profile={profile} gone={gone} definitions={definitions}
                onEdit={() => setEditing({ profile, initial: draftOf(profile) })} onDelete={() => void remove(profile)} />
            ))}
          </ListRowGroup>
        </div>
      </div>
    );
  }

  return (
    <div className="exec-profiles">
      <div className="exec-profiles-head">
        <div>
          <p>{t('executionProfiles.description')}</p>
          <p>{t('executionProfiles.runningNote')}</p>
        </div>
        <Button ref={addButton} size="sm" onClick={() => add(blankDraft())}>{t('executionProfiles.add')}</Button>
      </div>
      {error && (
        <Notice tone="danger" role="alert" action={<Button size="sm" onClick={() => void reload()}>{t('executionProfiles.retry')}</Button>}>
          {t('executionProfiles.loadFailed', { error })}
        </Notice>
      )}
      {body}
      {editing && (
        <ExecutionProfileDialog profile={editing.profile} initial={editing.initial} definitions={definitions}
          reload={reload} onSaved={() => void saved()} onClose={closeDialog} />
      )}
    </div>
  );
}
