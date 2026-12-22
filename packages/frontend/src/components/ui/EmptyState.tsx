import React from 'react';
import { Icon, type IconName } from './Icon';

interface EmptyStateProps {
  title: string;
  description?: string;
  action?: React.ReactNode;
}

interface CompactStateProps extends EmptyStateProps {
  icon: IconName;
  tone?: 'neutral' | 'warning' | 'danger';
}

/** The state of a narrow panel (a sidebar): an icon, one sentence, why, and what to do about it. */
export function CompactState({ icon, tone = 'neutral', title, description, action }: CompactStateProps) {
  return (
    <div className={`compact-state is-${tone}`}>
      <Icon name={icon} size={24} />
      <h3>{title}</h3>
      {description && <p>{description}</p>}
      {action && <div className="compact-state-actions">{action}</div>}
    </div>
  );
}

export function EmptyState({ title, description, action }: EmptyStateProps) {
  return (
    <div style={{ textAlign: 'center', padding: '60px 20px', color: 'var(--text-dim)' }}>
      <h3 style={{ fontSize: 'var(--font-lg)', marginBottom: 8, color: 'var(--text)' }}>{title}</h3>
      {description && <p style={{ fontSize: 'var(--font-md)', marginBottom: 16 }}>{description}</p>}
      {action}
    </div>
  );
}
