import { useTranslation } from 'react-i18next';
import type { RouteResponse } from '@azito/contract';
import { DocsLink, Notice, SecretNamesValue, VisibleText } from '../ui';

type View = RouteResponse<'GET /api/tasks/:id/execution-approval'>;
type Repository = NonNullable<View['execution']['repository']>;

interface ExecutionApprovalContentProps {
  data: Pick<View, 'allowDegradedReason' | 'title' | 'description' | 'secretNames' | 'pendingFollowUpPreview' | 'pendingFollowUpPhases'> & {
    execution: Omit<View['execution'], 'repository' | 'baseBranchUnresolvable'> & {
      repository: Pick<Repository, 'url' | 'owner' | 'repoName'> | null;
      baseBranchUnresolvable?: boolean;
    };
  };
  /** The whole follow-up that would be sent, where the caller has it; else its preview is shown. */
  followUpBody?: string | null;
}

/**
 * What a person approves when a task with text from outside is to run: the text, and what would run where with which secrets.
 * The task's text is shown as PLAIN TEXT (never Markdown): it can be written by an attacker, and must not forge links, images
 * or layout that pass for AZITO's own.
 */
export default function ExecutionApprovalContent({ data, followUpBody }: ExecutionApprovalContentProps) {
  const { t } = useTranslation('tasks');
  const followUp = followUpBody ?? data.pendingFollowUpPreview;
  // Text imported from an issue ends its lines with CR LF: that is a line end, not a character to point out.
  const lines = (text: string) => text.replace(/\r\n/g, '\n');
  return (
    <>
      {/* Issue #29 Step 3a: the project server is configured for 'allow'
          (unattended execution), but this task still landed here because
          the run-time 3-point AND gate downgraded it — explain why, so
          this doesn't look like an ordinary manual-approval block. */}
      {data.allowDegradedReason && (
        <Notice tone="warning">
          {t('executionApproval.allowDegraded.notice')}
          <span style={{ display: 'block', marginTop: 2 }}>
            {t(`executionApproval.allowDegraded.reason.${data.allowDegradedReason}`)}
          </span>
          <span style={{ display: 'block', marginTop: 4 }}>
            <DocsLink page="isolated-execution" />
          </span>
        </Notice>
      )}

      {/* Untrusted content — plain text, visually distinct from AZITO's own UI chrome. */}
      <div>
        <div style={{ fontSize: 'var(--font-xs)', color: 'var(--danger)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 4 }}>
          {t('executionApproval.untrustedContentLabel')}
        </div>
        <div style={{
          border: '1px dashed var(--danger-a35)', borderRadius: 'var(--radius-md)', background: 'var(--bg)',
          padding: '10px 12px', maxHeight: 260, overflowY: 'auto',
        }}>
          <div style={{ fontSize: 'var(--font-md)', fontWeight: 600, color: 'var(--text)', marginBottom: 6, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
            <VisibleText text={lines(data.title)} />
          </div>
          <pre style={{
            margin: 0, fontFamily: 'inherit', fontSize: 'var(--font-sm)', color: 'var(--text)',
            whiteSpace: 'pre-wrap', wordBreak: 'break-word',
          }}>
            {data.description ? <VisibleText text={lines(data.description)} /> : t('executionApproval.noDescription')}
          </pre>
        </div>
      </div>

      {/* Resolved execution context — where/what/which secrets. */}
      <div>
        <div style={{ fontSize: 'var(--font-xs)', color: 'var(--text-dim)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.4, marginBottom: 4 }}>
          {t('executionApproval.contextLabel')}
        </div>
        <div style={{
          border: '1px solid var(--border)', borderRadius: 'var(--radius-md)', background: 'var(--bg)',
          padding: '10px 12px', display: 'grid', gridTemplateColumns: 'max-content 1fr', rowGap: 6, columnGap: 12,
          fontSize: 'var(--font-sm)',
        }}>
          <span style={{ color: 'var(--text-dim)' }}>{t('executionApproval.fields.unit')}</span>
          <span style={{ color: 'var(--text)', wordBreak: 'break-word' }}>{data.execution.unitName ?? t('executionApproval.unresolved')}</span>

          <span style={{ color: 'var(--text-dim)' }}>{t('executionApproval.fields.server')}</span>
          <span style={{ color: 'var(--text)', wordBreak: 'break-word' }}>{data.execution.serverName ?? t('executionApproval.unresolved')}</span>

          <span style={{ color: 'var(--text-dim)' }}>{t('executionApproval.fields.workingDirectory')}</span>
          <span style={{ color: 'var(--text)', wordBreak: 'break-word' }}>{data.execution.workingDirectory ?? t('executionApproval.unresolved')}</span>

          <span style={{ color: 'var(--text-dim)' }}>{t('executionApproval.fields.branches')}</span>
          <span style={{ color: 'var(--text)', wordBreak: 'break-word' }}>
            {t('executionApproval.branchesValue', {
              base: data.execution.branches.base || '—',
              target: data.execution.branches.target || '—',
              work: data.execution.branches.work || '—',
            })}
          </span>

          <span style={{ color: 'var(--text-dim)' }}>{t('executionApproval.fields.phases')}</span>
          <span style={{ color: 'var(--text)', wordBreak: 'break-word' }}>
            {data.execution.phases.length > 0
              ? data.execution.phases.map((p) => `${p.phase} (${p.sidekickName ?? t('executionApproval.unresolved')})`).join(', ')
              : t('executionApproval.unresolved')}
          </span>

          <span style={{ color: 'var(--text-dim)' }}>{t('executionApproval.fields.repository')}</span>
          <span style={{ color: 'var(--text)', wordBreak: 'break-word' }}>
            {data.execution.repository
              ? (data.execution.repository.owner && data.execution.repository.repoName
                ? `${data.execution.repository.owner}/${data.execution.repository.repoName}`
                : data.execution.repository.url)
              : t('executionApproval.noRepository')}
          </span>

          <span style={{ color: 'var(--text-dim)' }}>{t('executionApproval.fields.secrets')}</span>
          <SecretNamesValue names={data.secretNames} />

          {data.execution.isolationIntent && (
            <>
              <span style={{ color: 'var(--text-dim)' }}>{t('executionApproval.fields.isolation')}</span>
              <span style={{ color: 'var(--accent)', wordBreak: 'break-word' }}>{t('executionApproval.isolatedNotice')}</span>
            </>
          )}
        </div>
      </div>

      {data.execution.baseBranchUnresolvable && (
        <Notice tone="warning">
          {t('executionApproval.baseBranchUnresolvable')}
        </Notice>
      )}

      {followUp && (
        <div className="raised-surface" style={{
          padding: '8px 12px',
          marginTop: 8,
          background: 'var(--bg-elevated)',
          borderRadius: 'var(--radius-sm)',
          fontSize: 'var(--font-sm)',
          lineHeight: 1.5,
        }}>
          <div style={{ fontWeight: 500, marginBottom: 4, color: 'var(--text-dim)' }}>
            {t('executionApproval.followUpPreview')}
          </div>
          {data.pendingFollowUpPhases && data.pendingFollowUpPhases.length > 0 && (
            <div style={{ marginBottom: 4, fontSize: 'var(--font-xs)', color: 'var(--text-dim)' }}>
              {data.pendingFollowUpPhases.join(', ')}
            </div>
          )}
          <div style={{
            whiteSpace: 'pre-wrap',
            fontFamily: 'var(--font-mono)',
            fontSize: 'var(--font-xs)',
            color: 'var(--text-primary)',
          }}>
            <VisibleText text={lines(followUp)} />
          </div>
        </div>
      )}

      <div style={{ fontSize: 'var(--font-xs)', color: 'var(--text-dim)' }}>
        {t('executionApproval.reapprovalNote')}
      </div>
    </>
  );
}
