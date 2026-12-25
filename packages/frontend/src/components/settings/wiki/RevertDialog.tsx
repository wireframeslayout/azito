import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { Button, LoadingState, Notice, ResponsiveDialog } from '../../ui';
import { splitHeader } from './diffModel';
import { WikiDiff } from './WikiDiff';
import type { DiffLine } from './wikiTypes';

export interface RevertEffect {
  /** What going back does: removed lines leave, added lines come back. */
  lines: DiffLine[];
  /** The lines are of a whole page file, header included. */
  pageFile?: boolean;
  /** Set when it cannot be done, with what to do instead. */
  blocked?: string;
}

interface RevertDialogProps {
  title: string;
  /** What else it does, besides the lines. */
  note?: string;
  /** Null while it is being read. */
  effect: RevertEffect | null;
  error?: string | null;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

function Effect({ effect, title }: { effect: RevertEffect; title: string }) {
  const { t } = useTranslation('wiki');
  const body = effect.pageFile ? splitHeader(effect.lines).body : effect.lines;
  const count = (type: DiffLine['type']): number => body.filter((line) => line.type === type).length;
  return (
    <>
      <p className="wiki-dim">{t('revert.summary', { removed: count('remove'), restored: count('add') })}</p>
      <WikiDiff lines={effect.lines} label={title} pageFile={effect.pageFile} />
      {effect.blocked && <Notice tone="warning">{effect.blocked}</Notice>}
    </>
  );
}

/** Shows what going back does before it does it. Used for one change and for everything since a page was last seen. */
export function RevertDialog({ title, note, effect, error, busy, onConfirm, onClose }: RevertDialogProps) {
  const { t } = useTranslation(['wiki', 'common']);
  const mobile = useIsMobile();
  return (
    <ResponsiveDialog mobile={mobile} title={title} onClose={onClose} maxWidth={640}>
      <div className="wiki-stack">
        {error && <Notice tone="danger" role="alert">{t('loadFailed', { error })}</Notice>}
        {!error && !effect && <div role="status"><LoadingState /></div>}
        {effect && <Effect effect={effect} title={title} />}
        {note && <p className="wiki-dim">{note}</p>}
        <div className="wiki-row wiki-end">
          <Button size="sm" onClick={onClose}>{t('common:actions.cancel')}</Button>
          <Button size="sm" variant="danger" loading={busy} disabled={!effect || effect.blocked !== undefined} onClick={onConfirm}>{t('revert.confirm')}</Button>
        </div>
      </div>
    </ResponsiveDialog>
  );
}
