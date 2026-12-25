import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { FILE_UPLOAD_LIMIT_MAX_MB, UPLOAD_LIMIT_MIN_MB } from '@azito/shared';
import { callApiWithStatus } from '../../../api/contractClient';
import FormField from '../../FormField';
import { Button, FormInput, LoadingState, Notice } from '../../ui';

const MB = 1024 * 1024;
const MIN_MB = UPLOAD_LIMIT_MIN_MB;
const MAX_MB = FILE_UPLOAD_LIMIT_MAX_MB;

type Status = 'loading' | 'ready' | 'saving' | 'saved';

/** How large one file uploaded from the file explorer may be. It is its own setting, saved apart from the storage connection. */
export function FileUploadLimitField() {
  const { t } = useTranslation('settings');
  const [value, setValue] = useState('');
  const [status, setStatus] = useState<Status>('loading');
  const [error, setError] = useState<string | null>(null);
  const megabytes = Number(value);
  const isValid = Number.isInteger(megabytes) && megabytes >= MIN_MB && megabytes <= MAX_MB;

  useEffect(() => {
    callApiWithStatus('GET /api/files/upload-settings')
      .then(({ status: code, body }) => {
        if (code >= 400) throw new Error(`HTTP ${code}`);
        setValue(String(Math.round((body as { maxFileSize: number }).maxFileSize / MB)));
      })
      .catch(() => setError(t('fileUpload.loadFailed')))
      .finally(() => setStatus('ready'));
  }, [t]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!isValid) return;
    setStatus('saving');
    setError(null);
    try {
      const { status: code } = await callApiWithStatus('PUT /api/files/upload-settings', { body: { maxFileSize: megabytes * MB } });
      if (code >= 400) throw new Error(`HTTP ${code}`);
      setStatus('saved');
    } catch {
      setError(t('fileUpload.saveFailed'));
      setStatus('ready');
    }
  }

  if (status === 'loading') return <LoadingState />;
  return (
    <form className="file-upload-limit" onSubmit={(event) => void save(event)} noValidate>
      <h3>{t('fileUpload.heading')}</h3>
      <FormField htmlFor="file-upload-limit" label={t('fileUpload.maxFileSize')} hint={t('fileUpload.hint', { min: MIN_MB, max: MAX_MB })}>
        <FormInput id="file-upload-limit" type="number" min={MIN_MB} max={MAX_MB} step={1} value={value} aria-invalid={value !== '' && !isValid}
          onChange={(event) => { setValue(event.target.value); setStatus('ready'); setError(null); }} />
      </FormField>
      {error && <Notice tone="danger">{error}</Notice>}
      <div className="file-upload-limit-actions">
        <Button type="submit" variant="primary" disabled={!isValid} loading={status === 'saving'} loadingLabel={t('storage.saving')}>{t('fileUpload.save')}</Button>
        <span role="status">{status === 'saved' ? t('fileUpload.saved') : ''}</span>
      </div>
    </form>
  );
}
