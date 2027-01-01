import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { RouteResponse } from '@azito/contract';
import { callApiWithStatusAt, contractPathAt } from '../../../api/contractClient';
import { Button, FormInput, FormSelect } from '../../ui';

type Issue = RouteResponse<'GET /api/projects/:id/remote-issues'>['issues'][number];

/** The number of an issue, chosen among the open ones or typed. */
export default function IssuePicker({ projectId, repositoryId, value, disabled, onPick }: {
  projectId: number;
  repositoryId: number;
  value: number | null;
  disabled: boolean;
  onPick: (issue: number) => void;
}) {
  const { t } = useTranslation('automations');
  const [issues, setIssues] = useState<Issue[] | 'failed' | null>(null);
  const [typed, setTyped] = useState('');
  useEffect(() => {
    let gone = false;
    const path = contractPathAt('GET /api/projects/:id/remote-issues', `/projects/${projectId}/remote-issues?repo_id=${repositoryId}&state=open&per_page=100`);
    callApiWithStatusAt('GET /api/projects/:id/remote-issues', path).then((result) => {
      if (gone) return;
      setIssues(result.status === 200 ? (result.body as RouteResponse<'GET /api/projects/:id/remote-issues'>).issues : 'failed');
    }, () => { if (!gone) setIssues('failed'); });
    return () => { gone = true; };
  }, [projectId, repositoryId]);
  const number = /^[1-9][0-9]*$/.test(typed) ? Number(typed) : null;
  const listed = Array.isArray(issues) ? issues : [];

  return (
    <div className="automation-issue-picker">
      <label>
        <span className="automation-meta">{t('trial.fromList')}</span>
        <FormSelect
          value={value !== null && listed.some((issue) => issue.number === value) ? String(value) : ''}
          disabled={disabled || listed.length === 0}
          onChange={(event) => { if (event.target.value) { setTyped(event.target.value); onPick(Number(event.target.value)); } }}
        >
          <option value="">{t(issues === null ? 'trial.readingList' : listed.length === 0 ? 'trial.noList' : 'trial.choose')}</option>
          {listed.map((issue) => <option key={issue.number} value={issue.number}>{`#${issue.number} ${issue.title}`}</option>)}
        </FormSelect>
      </label>
      {issues === 'failed' && <p className="automation-error" role="alert">{t('trial.listFailed')}</p>}
      <form className="automation-issue-number" onSubmit={(event) => { event.preventDefault(); if (number !== null) onPick(number); }}>
        <label>
          <span className="automation-meta">{t('trial.number')}</span>
          <FormInput inputMode="numeric" value={typed} disabled={disabled} onChange={(event) => setTyped(event.target.value.trim())} />
        </label>
        <Button type="submit" size="sm" disabled={disabled || number === null}>{t('trial.readIssue')}</Button>
      </form>
    </div>
  );
}
