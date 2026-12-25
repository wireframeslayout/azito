import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useToast } from '../../../hooks/useToast';
import FormField from '../../FormField';
import { Button, FormInput, ToggleField } from '../../ui';
import { LoadBoundary } from './LoadBoundary';
import { useLoad } from './useLoad';
import { messageOf, wikiCall } from './wikiApi';
import type { WikiSettings } from './wikiTypes';

const MAX_LINES = 100;

function Form({ initial }: { initial: WikiSettings }) {
  const { t } = useTranslation(['wiki', 'common']);
  const { showToast } = useToast();
  const [enabled, setEnabled] = useState(initial.autoApplyEnabled);
  const [lines, setLines] = useState(String(initial.autoApplyMaxLines));
  const [saving, setSaving] = useState(false);
  const value = Number(lines);
  const valid = Number.isInteger(value) && value >= 1 && value <= MAX_LINES;

  const save = async () => {
    setSaving(true);
    try {
      await wikiCall('PUT /api/wiki/settings', { body: { autoApplyEnabled: enabled, autoApplyMaxLines: value } });
      showToast(t('settings.saved'));
    } catch (err) {
      showToast(messageOf(err), { error: true });
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="wiki-stack" onSubmit={(e) => { e.preventDefault(); if (valid) void save(); }}>
      <ToggleField checked={enabled} onChange={setEnabled} label={t('settings.auto')} description={t('settings.autoHint')} />
      <FormField label={t('settings.maxLines')} htmlFor="wiki-max-lines" hint={t('settings.maxLinesHint')}
        error={valid ? undefined : t('settings.maxLinesError', { max: MAX_LINES })}>
        <FormInput id="wiki-max-lines" type="number" min={1} max={MAX_LINES} value={lines} disabled={!enabled}
          aria-invalid={!valid} onChange={(e) => setLines(e.target.value)} />
      </FormField>
      <div className="wiki-row wiki-end">
        <Button size="sm" variant="primary" type="submit" loading={saving} disabled={!valid}>{t('common:actions.save')}</Button>
      </div>
    </form>
  );
}

export function WikiSettingsForm() {
  const loaded = useLoad(() => wikiCall('GET /api/wiki/settings'), 'settings');
  return <LoadBoundary loaded={loaded}>{(settings) => <Form initial={settings} />}</LoadBoundary>;
}
