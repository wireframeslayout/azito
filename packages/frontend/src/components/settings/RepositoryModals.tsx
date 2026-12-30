import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { repositoryIdentityChanged } from '@azito/shared';
import { callApiAt } from '../../api/contractClient';
import { failureOf } from '../../lib/failureReason';
import Modal from '../Modal';
import { Button, Notice } from '../ui';
import { useToast } from '../../hooks/useToast';
import RepositoryFormFields from './RepositoryFormFields';
import { buildRepositoryCreatePayload, EMPTY_REPOSITORY_FORM, repositoryUrlForForm, resolveRepositoryRegistration, type RepositoryFormError, type RepositoryFormValues } from '../../lib/repositoryForm';

interface AddRepositoryModalProps {
  open: boolean;
  projectId: number;
  /** 登録が完了したとき。呼び出し側が一覧を再取得する。モーダルはここで自分を閉じる。 */
  onAdded: (repositoryId: number) => void;
  onClose: () => void;
}

/**
 * リポジトリ登録モーダル。プロジェクト設定「リポジトリ」とワークスペースの
 * リポジトリサイドバーの両方がこれを開く（それぞれにあったインラインフォームを
 * 置き換えたもの）。先行例は settings/EnvironmentModals.tsx。
 *
 * 入力状態と POST はモーダルが持つ（呼び出し側 2 箇所で同じ state を二重に
 * 持たないため）。`open` が false の間は Modal が null を返してアンマウント
 * されるので、閉じれば入力は破棄される。
 */
export function AddRepositoryModal({ open, projectId, onAdded, onClose }: AddRepositoryModalProps) {
  const { t } = useTranslation(['git', 'common']);
  const { showToast } = useToast();
  const [values, setValues] = useState<RepositoryFormValues>(EMPTY_REPOSITORY_FORM);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<RepositoryFormError | null>(null);
  const handleClose = useCallback(() => {
    setValues(EMPTY_REPOSITORY_FORM);
    setError(null);
    onClose();
  }, [onClose]);

  // 入力を直せばその場でエラー表示を消す（送信し直すまで赤いままにしない）。
  const handleChange = useCallback((next: RepositoryFormValues) => {
    setValues(next);
    setError(null);
  }, []);

  const handleSubmit = useCallback(async () => {
    const result = buildRepositoryCreatePayload(values);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setSaving(true);
    const request = callApiAt('POST /api/projects/:id/repositories', `/projects/${projectId}/repositories`, { body: result.payload });
    const outcome = await request.then(
      async (body) => ({ body, failure: await failureOf(Promise.resolve(body)) }),
      async (error: unknown) => ({ body: null, failure: await failureOf(Promise.reject(error)) }),
    );
    setSaving(false);
    if (outcome.failure) return showToast(t('common:errors.saveFailed', { error: outcome.failure }));
    setValues(EMPTY_REPOSITORY_FORM);
    setError(null);
    if (outcome.body) onAdded(outcome.body.id);
  }, [values, projectId, onAdded, showToast, t]);

  return (
    <Modal
      title={t('repo.addRepository')}
      open={open}
      onClose={handleClose}
      maxWidth={560}
      actions={(
        <Button
          variant="primary"
          onClick={handleSubmit}
          loading={saving}
          loadingLabel={t('common:actions.saving')}
        >
          {t('common:actions.add')}
        </Button>
      )}
    >
      <RepositoryFormFields
        values={values}
        onChange={handleChange}
        urlError={error === 'url_required' ? t('repo.urlRequired') : undefined}
        providerError={error === 'provider_required' ? t('repo.providerRequired') : undefined}
        disabled={saving}
      />
    </Modal>
  );
}

export function EditRepositoryModal({ open, projectId, repository, onSaved, onClose }: {
  open: boolean;
  projectId: number;
  repository: { id: number; url: string | null; name: string | null; provider: string; owner: string | null; repoName: string | null; hasToken?: boolean };
  onSaved: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation(['git', 'common']);
  const { showToast } = useToast();
  const safeUrl = repositoryUrlForForm(repository.url);
  const [values, setValues] = useState<RepositoryFormValues>(() => ({
    url: safeUrl, provider: repository.provider as RepositoryFormValues['provider'], displayName: repository.name ?? '', owner: repository.owner ?? '', repoName: repository.repoName ?? '', token: '',
  }));
  const [urlChanged, setUrlChanged] = useState(false);
  const [clearToken, setClearToken] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<RepositoryFormError | null>(null);
  const resolved = buildRepositoryCreatePayload(values);
  const identityChanged = repositoryIdentityChanged({ ...repository, url: repository.url ?? '' }, {
    url: urlChanged ? values.url : repository.url ?? '', provider: resolved.ok ? resolved.payload.provider : repository.provider,
    owner: values.owner, repoName: values.repoName,
  });
  const submit = useCallback(async () => {
    const result = buildRepositoryCreatePayload(values);
    if (!result.ok && urlChanged) { setError(result.error); return; }
    setSaving(true);
    const failure = await failureOf(callApiAt('PUT /api/projects/:id/repositories/:rid', `/projects/${projectId}/repositories/${repository.id}`, { body: {
      ...(urlChanged && result.ok ? { url: result.payload.url } : {}), name: values.displayName.trim(), token: values.token.trim() || undefined,
      ...(result.ok ? { provider: result.payload.provider, owner: values.owner.trim(), repo_name: values.repoName.trim() } : {}), clear_token: clearToken,
    } }));
    setSaving(false);
    if (failure) return showToast(t('common:errors.saveFailed', { error: failure }));
    onSaved();
  }, [values, urlChanged, clearToken, projectId, repository.id, repository.provider, onSaved, showToast, t]);
  // Another URL names another owner and repository, or none that can be told: the old ones do not stay with it.
  const change = (next: RepositoryFormValues) => {
    const parsed = next.url === values.url ? null : resolveRepositoryRegistration(next.url);
    const restored = next.url === safeUrl;
    setValues(!parsed ? next : {
      ...next,
      owner: restored ? repository.owner ?? '' : parsed.owner ?? '',
      repoName: restored ? repository.repoName ?? '' : parsed.repoName ?? '',
    });
    setUrlChanged(next.url !== safeUrl);
    setError(null);
  };
  return <Modal title={t('repo.editRepository')} open={open} onClose={onClose} maxWidth={560} actions={(
    <Button variant="primary" onClick={() => void submit()} loading={saving} loadingLabel={t('common:actions.saving')}>{t('common:actions.save')}</Button>
  )}>
    {identityChanged && <Notice tone="warning">{t('repo.editCredentialReset')}</Notice>}
    {repository.hasToken && !identityChanged && <Button size="sm" onClick={() => setClearToken(true)} disabled={saving || clearToken}>{t('repo.clearSavedToken')}</Button>}
    <RepositoryFormFields values={values} onChange={change} urlError={error === 'url_required' ? t('repo.urlRequired') : undefined} providerError={error === 'provider_required' ? t('repo.providerRequired') : undefined} disabled={saving} />
  </Modal>;
}
