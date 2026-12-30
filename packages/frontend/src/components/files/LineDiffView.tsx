import { useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Overlay } from '../ui/Overlay';
import { Button } from '../ui/Button';
import { VisibleText } from '../ui/VisibleText';
import type { DiffLine, EndingChange } from '../../utils/lineDiff';
import { LINE_ENDING_NAMES, type LineEnding } from '../../utils/lineEndings';

interface LineDiffViewProps {
  lines: DiffLine[] | null;
  /** Every line's ending changes: said once, instead of on each line. */
  endingChange?: EndingChange | null;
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

export function LineDiffView({ lines, endingChange, mobile, onClose, title, leftLabel, rightLabel, actions, markUnusual }: LineDiffViewProps) {
  const { t } = useTranslation('files');
  const titleId = useId();
  const row = (prefix: string, text: string, ending?: LineEnding): ReactNode => <>
    {prefix}{markUnusual ? <VisibleText text={text} /> : text}
    {ending && <span style={{ marginLeft: 'var(--space-2)', padding: '0 var(--space-1)', border: '1px solid currentColor', borderRadius: 'var(--radius-sm)', fontSize: 'var(--font-xs)' }}>{LINE_ENDING_NAMES[ending]}</span>}
  </>;
  const shown: DiffLine[] | null = endingChange && lines ? lines.map((line) => (line.kind === 'eol' ? { kind: 'same', text: line.text } : line)) : lines;
  // Nothing but the endings differs: the sentence says it all.
  const onlyEndings = !!endingChange && !!shown && shown.every((line) => line.kind === 'same');
  return <Overlay open onClose={onClose} labelledBy={titleId} maxWidth={mobile ? '100vw' : '90vw'} maxHeight={mobile ? '100dvh' : '90vh'} style={mobile ? { width: '100vw', height: '100dvh', borderRadius: 0 } : undefined}>
    <h2 id={titleId} style={{ margin: '0 0 var(--space-3)', fontSize: 'var(--font-lg)' }}>{title ?? t('editor.diff')}</h2>
    {endingChange && <p style={{ margin: '0 0 var(--space-3)' }}>{t('editor.allLineEndings', { before: LINE_ENDING_NAMES[endingChange.before], after: LINE_ENDING_NAMES[endingChange.after] })}</p>}
    {shown === null ? <p>{t('editor.diffUnavailable')}</p> : !onlyEndings && <div style={{ overflow: 'auto' }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 'var(--space-2)' }}><strong>{leftLabel ?? t('editor.latest')}</strong><strong>{rightLabel ?? t('editor.yours')}</strong></div>
      <div style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--font-sm)' }}>{shown.map((line, index) => {
        const removed = line.kind === 'removed' || line.kind === 'eol';
        const added = line.kind === 'added' || line.kind === 'eol';
        return <div key={index} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 'var(--space-2)' }}>
          <div style={{ color: removed ? 'var(--danger)' : 'var(--text)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{line.kind !== 'added' ? row(removed ? '- ' : '  ', line.text, line.kind === 'eol' ? line.before : undefined) : '\u00a0'}</div>
          <div style={{ color: added ? 'var(--success)' : 'var(--text)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{line.kind !== 'removed' ? row(added ? '+ ' : '  ', line.text, line.kind === 'eol' ? line.after : undefined) : '\u00a0'}</div>
        </div>;
      })}</div>
    </div>}
    <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 'var(--space-2)', marginTop: 'var(--space-3)' }}>{actions}<Button size="sm" onClick={onClose}>{t('editor.closeDiff')}</Button></div>
  </Overlay>;
}
