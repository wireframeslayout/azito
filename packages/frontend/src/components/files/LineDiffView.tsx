import { useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Overlay } from '../ui/Overlay';
import { Button } from '../ui/Button';
import { VisibleText } from '../ui/VisibleText';
import type { DiffLine } from '../../utils/lineDiff';

interface LineDiffViewProps {
  lines: DiffLine[] | null;
  mobile: boolean;
  onClose: () => void;
  title?: ReactNode;
  leftLabel?: string;
  rightLabel?: string;
  /** Buttons beside the one that closes. */
  actions?: ReactNode;
  /** Shows what the eye cannot tell (invisible characters, direction controls) as its code. */
  markUnusual?: boolean;
}

export function LineDiffView({ lines, mobile, onClose, title, leftLabel, rightLabel, actions, markUnusual }: LineDiffViewProps) {
  const { t } = useTranslation('files');
  const titleId = useId();
  const row = (prefix: string, text: string): ReactNode => (markUnusual ? <>{prefix}<VisibleText text={text} /></> : `${prefix}${text}`);
  return <Overlay open onClose={onClose} labelledBy={titleId} maxWidth={mobile ? '100vw' : '90vw'} maxHeight={mobile ? '100dvh' : '90vh'} style={mobile ? { width: '100vw', height: '100dvh', borderRadius: 0 } : undefined}>
    <h2 id={titleId} style={{ margin: '0 0 var(--space-3)', fontSize: 'var(--font-lg)' }}>{title ?? t('editor.diff')}</h2>
    {lines === null ? <p>{t('editor.diffUnavailable')}</p> : <div style={{ overflow: 'auto' }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 'var(--space-2)' }}><strong>{leftLabel ?? t('editor.latest')}</strong><strong>{rightLabel ?? t('editor.yours')}</strong></div>
      <div style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--font-sm)' }}>{lines.map((line, index) => <div key={index} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 'var(--space-2)' }}>
        <div style={{ color: line.kind === 'removed' ? 'var(--danger)' : 'var(--text)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{line.kind !== 'added' ? row(line.kind === 'removed' ? '- ' : '  ', line.text) : '\u00a0'}</div>
        <div style={{ color: line.kind === 'added' ? 'var(--success)' : 'var(--text)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{line.kind !== 'removed' ? row(line.kind === 'added' ? '+ ' : '  ', line.text) : '\u00a0'}</div>
      </div>)}</div>
    </div>}
    <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 'var(--space-2)', marginTop: 'var(--space-3)' }}>{actions}<Button size="sm" onClick={onClose}>{t('editor.closeDiff')}</Button></div>
  </Overlay>;
}
