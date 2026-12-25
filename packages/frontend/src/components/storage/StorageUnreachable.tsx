import { useState } from 'react';
import { callApiWithStatusAt } from '../../api/contractClient';
import { canCreateBucket } from './bucketAction';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Button, CompactState } from '../ui';
import { paths } from '../../paths';

interface Props { projectId: number; reason: string; onRetry: () => void; }

export function StorageUnreachable({ projectId, reason, onRetry }: Props) {
  const { t } = useTranslation('storage');
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const createBucket = async () => {
    setBusy(true); setError(false);
    try {
      const response = await callApiWithStatusAt('POST /api/projects/:id/storage/bucket', `/projects/${projectId}/storage/bucket`);
      if (response.status < 200 || response.status >= 300) throw new Error('Bucket creation failed');
      onRetry();
    } catch { setError(true); } finally { setBusy(false); }
  };
  return <div role="status">
    <CompactState icon="warning" tone="warning" title={t('unreachable.title')} description={t(`unreachable.reasons.${reason}`, { defaultValue: t('unreachable.reasons.unknown') })}
      action={<>
        {canCreateBucket(reason) && <Button size="sm" variant="primary" onClick={() => void createBucket()} disabled={busy}>{busy ? t('unreachable.creatingBucket') : t('unreachable.createBucket')}</Button>}
        <Button size="sm" variant={canCreateBucket(reason) ? 'default' : 'primary'} onClick={onRetry} disabled={busy}>{t('unreachable.retry')}</Button>
        <Button size="sm" onClick={() => navigate(paths.settings('storage'))}>{t('unreachable.settings')}</Button>
      </>} />
    {error && <p role="alert" className="storage-message is-error">{t('unreachable.createBucketError')}</p>}
  </div>;
}
