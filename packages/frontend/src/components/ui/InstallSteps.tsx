import type { ReactNode } from 'react';

export interface InstallStep {
  step: string;
  status: 'running' | 'ok' | 'error';
  message: string;
  code?: string;
  detail?: string;
}

export function InstallSteps({ steps, renderMessage }: { steps: InstallStep[]; renderMessage?: (step: InstallStep) => ReactNode }) {
  return (
    <div style={{ fontSize: 'var(--font-sm)', lineHeight: 1.8, padding: '8px 0' }}>
      {steps.map((s, i) => (
        <div key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-1)', minWidth: 0, color: s.status === 'error' ? 'var(--danger)' : s.status === 'ok' ? 'var(--success)' : 'var(--text-dim)' }}>
          <span style={{ flexShrink: 0 }}>{s.status === 'ok' ? '✓' : s.status === 'error' ? '✗' : '…'}</span>
          <span style={{ textTransform: 'capitalize', flexShrink: 0, whiteSpace: 'nowrap' }}>{s.step}</span>
          <span style={{ minWidth: 0, overflowWrap: 'anywhere', color: 'var(--text-dim)', fontSize: 'var(--font-xs)' }}>{renderMessage ? renderMessage(s) : s.message}</span>
        </div>
      ))}
    </div>
  );
}
