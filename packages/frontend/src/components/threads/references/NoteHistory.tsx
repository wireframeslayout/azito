import type { RouteResponse } from '@azito/contract';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../../api/contractClient';
import { useHeldStill } from '../../../hooks/useHeldStill';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { useKeptPlaces } from '../../../hooks/useKeptPlaces';
import { useLoaded } from '../../../hooks/useLoaded';
import { pressValue, usePressGuard } from '../../../hooks/usePressGuard';
import { OWN_GUARD } from '../../../hooks/usePressedTarget';
import { lastInputModality } from '../../../lib/inputModality';
import { lineDiff, wholeEndingChange } from '../../../utils/lineDiff';
import { formatRelativeTime } from '../../../utils/time';
import { LineDiffView } from '../../files/LineDiffView';
import { Button, LoadingState, Notice, ResponsiveDialog, VisibleText } from '../../ui';
import { ListRow } from '../../ui/ListRow';
import { useNoteWriter } from './noteWriter';
import type { ThreadNote } from './ThreadNoteBackend';
import { useMounted } from './useMounted';

type Versions = RouteResponse<'GET /api/threads/:id/note/versions'>;
type Version = RouteResponse<'GET /api/threads/:id/note/versions/:version'>;

interface NoteHistoryProps {
  threadId: number;
  current: ThreadNote;
  canRestore: boolean;
  /** `base`: the note the restored version was compared with. */
  onRestore: (body: string, base: ThreadNote) => void;
  onClose: () => void;
}

/** A version beside the note as it was when it was chosen: the two do not change under the person reading them. */
interface Compared {
  version: Version;
  now: ThreadNote;
}

/** The earlier versions of a note, each compared with the note of now. */
export default function NoteHistory({ threadId, current, canRestore, onRestore, onClose }: NoteHistoryProps) {
  const { t, i18n } = useTranslation('workspace');
  const mobile = useIsMobile();
  const mounted = useMounted();
  const writer = useNoteWriter();
  const id = String(threadId);
  const versions = useLoaded<Versions>(id, () => callApiWithStatus('GET /api/threads/:id/note/versions', { params: { id } }));
  const [compared, setCompared] = useState<Compared | null>(null);
  const [failure, setFailure] = useState<'refused' | 'notFound' | 'loadFailed' | null>(null);
  const { still, handlers: hold } = useHeldStill();
  const guard = usePressGuard(() => setFailure('refused'));
  const picks = useRef(0);
  const now = useRef(current);
  now.current = current;

  const readAt = useRef(current.version);
  useEffect(() => {
    if (readAt.current === current.version) return;
    readAt.current = current.version;
    versions.refresh();
  }, [current.version, versions.refresh]);

  const rows = (versions.data ?? []).map((entry) => ({ key: String(entry.version), gone: false, entry }));
  const shown = useKeptPlaces([{ id: 'versions', rows }], still, '')[0]?.rows ?? [];

  const pick = async (version: number) => {
    const mine = ++picks.current;
    setFailure(null);
    const answer = await callApiWithStatus('GET /api/threads/:id/note/versions/:version', { params: { id, version: String(version) } })
      .catch(() => null);
    // Another one was chosen meanwhile, or the list was closed.
    if (!mounted.current || picks.current !== mine) return;
    if (answer?.status === 200) {
      setCompared({ version: answer.body as Version, now: now.current });
    } else if (answer?.status === 404) {
      setFailure('notFound');
      versions.refresh();
    } else {
      setFailure('loadFailed');
    }
  };

  const failureText = failure === 'refused' ? t('threadReferences.pressedChanged')
    : failure && t(`threadReferences.note.history.${failure}`);
  const retry = <Button size="sm" onClick={() => versions.refresh()}>{t('threadReferences.retry')}</Button>;

  return (
    <>
      <ResponsiveDialog mobile={mobile} title={t('threadReferences.note.history.title')} onClose={onClose}>
        <p className="reference-error" aria-live="polite">{failureText}</p>
        {versions.error && <Notice tone="danger" role="alert" action={retry}>{t('threadReferences.note.history.listFailed')}</Notice>}
        {!versions.data && !versions.error && <LoadingState />}
        {versions.data?.length === 0 && <p className="references-empty">{t('threadReferences.note.history.empty')}</p>}
        <div {...{ [OWN_GUARD]: true }} {...hold} className="note-history"
          onFocus={() => { if (lastInputModality() === 'keyboard') hold.onFocus(); }}
          onPointerDownCapture={(event) => { hold.onPointerDownCapture(); guard.handlers.onPointerDownCapture(event); }}
          onPointerCancelCapture={guard.handlers.onPointerCancelCapture} onKeyDownCapture={guard.handlers.onKeyDownCapture}
          onClickCapture={guard.handlers.onClickCapture}
        >
          <ul className="references-list">
            {shown.map(({ key, gone, entry }) => (
              <ListRow key={key} size="sm" className="reference-row" disabled={gone}
                title={t('threadReferences.note.history.version', { version: entry.version })}
                description={(
                  <span className="note-version-meta">
                    <VisibleText text={writer(entry.updatedBy)} oneLine />
                    {' · '}
                    <time dateTime={entry.updatedAt} title={new Date(entry.updatedAt).toLocaleString(i18n.language)}>{formatRelativeTime(entry.updatedAt)}</time>
                    {entry.version === current.version && ` · ${t('threadReferences.note.history.current')}`}
                    {gone && ` · ${t('threadReferences.note.history.gone')}`}
                  </span>
                )}
                onClick={() => void pick(entry.version)}
                buttonProps={{ 'data-press': pressValue('version', key) }}
              />
            ))}
          </ul>
        </div>
      </ResponsiveDialog>
      {/* Beside the dialog, not in it: what is pressed in the comparison is not the dialog's to handle. */}
      {compared && (
        <LineDiffView lines={lineDiff(compared.now.body, compared.version.body)} endingChange={wholeEndingChange(compared.now.body, compared.version.body)} mobile={mobile} markUnusual
          title={(
            <>
              {t('threadReferences.note.history.diffTitle', { version: compared.version.version, current: compared.now.version })}
              <span className="note-diff-changed" role="status">{current.version !== compared.now.version && t('threadReferences.note.history.changed')}</span>
            </>
          )}
          leftLabel={t('threadReferences.note.history.now', { current: compared.now.version })}
          rightLabel={t('threadReferences.note.history.version', { version: compared.version.version })}
          actions={canRestore && <Button size="sm" variant="primary" onClick={() => onRestore(compared.version.body, compared.now)}>{t('threadReferences.note.history.restore')}</Button>}
          onClose={() => setCompared(null)}
        />
      )}
    </>
  );
}
