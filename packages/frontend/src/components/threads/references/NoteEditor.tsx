import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useConfirm } from '../../../hooks/useConfirm';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { useVirtualKeyboard } from '../../../hooks/useVirtualKeyboard';
import { lineDiff } from '../../../utils/lineDiff';
import { toLF } from '../../../utils/lineEndings';
import { LineDiffView } from '../../files/LineDiffView';
import { MarkdownKeyRow } from '../../files/MarkdownKeyRow';
import { readMarkdownViewMode, writeMarkdownViewMode, type MarkdownViewMode } from '../../files/markdownViewMode';
import { useTextFileDocument } from '../../files/useTextFileDocument';
import { useContainerSize } from '../../frame/next/tabs/useContainerSize';
import MarkdownRenderer from '../../MarkdownRenderer';
import { copyText } from '../../storage/storageFiles';
import { Button, LoadingState, Notice, SegmentedToggle } from '../../ui';
import { noteErrorText } from './noteErrors';
import { asText, createThreadNoteBackend, NOTE_PATH, type ThreadNote } from './ThreadNoteBackend';
import { useMounted } from './useMounted';

const CodeEditorView = lazy(() => import('../../editor/CodeEditorView'));

/** The limit of the hub, counted as it counts: in characters, not in UTF-16 units. */
const NOTE_MAX = 100_000;
/** From here on the characters left are shown. */
const COUNT_FROM = 5_000;
/** Narrower than this, the text and its preview do not fit side by side. */
const SPLIT_MIN_PX = 640;

/** An earlier version to put into the text being written; `seq` asks again for the same body. */
export interface NoteRestore {
  body: string;
  /** The note the version was compared with: the save is made against it, so that nothing unseen is replaced. */
  base: ThreadNote;
  seq: number;
}

interface NoteEditorProps {
  threadId: number;
  /** The newest note the section has read. */
  latest: ThreadNote | null;
  archived: boolean;
  gone: boolean;
  restore: NoteRestore | null;
  onRestoreDone: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onRefused: () => void;
  onSaved: () => void;
  onClose: () => void;
}

export default function NoteEditor({ threadId, latest, archived, gone, restore, onRestoreDone, onDirtyChange, onRefused, onSaved, onClose }: NoteEditorProps) {
  const { t } = useTranslation(['workspace', 'files']);
  const confirm = useConfirm();
  const mounted = useMounted();
  const mobile = useIsMobile();
  const keyboardVisible = useVirtualKeyboard();
  const root = useRef<HTMLDivElement>(null);
  const insertRef = useRef<((text: string) => void) | null>(null);
  /** The editor takes the keyboard when it next appears. */
  const focusNext = useRef(true);
  const refused = useRef(onRefused);
  refused.current = onRefused;
  const [backend] = useState(() => createThreadNoteBackend(threadId, (code) => noteErrorText(t, code), () => refused.current()));
  const doc = useTextFileDocument(backend, NOTE_PATH, onDirtyChange);
  const size = useContainerSize(root);
  const narrow = mobile || (size !== null && size.width < SPLIT_MIN_PX);
  // Opened to be written in: a browser left on the preview starts in the text all the same, and keeps its choice.
  const [mode, setMode] = useState<MarkdownViewMode>(() => (readMarkdownViewMode() === 'split' ? 'split' : 'source'));
  const [restores, setRestores] = useState(0);
  const [diff, setDiff] = useState(false);
  const [copied, setCopied] = useState<boolean | null>(null);
  const currentMode = narrow && mode === 'split' ? 'source' : mode;

  const length = Array.from(doc.content).length;
  const over = length > NOTE_MAX;
  const closed = archived || gone;
  const conflict = doc.conflict?.kind === 'text' ? doc.conflict : null;
  const sendable = !doc.saving && !doc.loading && !over && !closed;
  const canSave = sendable && doc.dirty && !conflict;
  const save = (force = false) => {
    if (force ? sendable : canSave) void doc.save(force);
  };
  // Ahead of what the section has read: saved from here, and no notice may come to say so.
  const version = doc.document?.version;
  useEffect(() => {
    if (version !== undefined && latest && Number(version) > latest.version) onSaved();
  }, [version]);

  // Gone from the screen: nothing written here is left to lose.
  const dirtyChange = useRef(onDirtyChange);
  dirtyChange.current = onDirtyChange;
  useEffect(() => () => dirtyChange.current(false), []);

  // Changed elsewhere. While saving the newest version may be our own, whose answer is still to come.
  const newer = !!doc.document && !!latest && !doc.saving && !doc.loading && !conflict && latest.version > Number(doc.document.version);
  const readFor = useRef(0);
  // An input method that is composing is not taken out from under it, also where the text reads as before.
  const [composing, setComposing] = useState(false);
  const composingRef = useRef(false);
  const compose = (on: boolean) => {
    composingRef.current = on;
    setComposing(on);
  };
  const mayReplace = () => {
    if (composingRef.current) return false;
    // The keyboard stays in the field when the field is made anew with the newer text.
    focusNext.current = !!root.current?.querySelector('.cm-content')?.contains(document.activeElement);
    return true;
  };
  const readNewer = () => doc.refresh(mayReplace).then((leftUnused) => {
    // To be asked for again once nothing is being written.
    if (leftUnused) readFor.current = 0;
  });
  useEffect(() => {
    // Not while a version is being put in: it stays over the note it was compared with.
    if (!newer || doc.dirty || composing || restore || readFor.current === latest!.version) return;
    readFor.current = latest!.version;
    void readNewer();
  }, [newer, doc.dirty, composing, restore, latest, doc.refresh]);
  const changedElsewhere = newer && doc.dirty && toLF(latest!.body) !== doc.content;

  const asked = useRef(0);
  useEffect(() => {
    // A save that is under way would put its own version under the text once it ends.
    if (!restore || !doc.document || doc.loading || doc.saving || asked.current === restore.seq) return;
    asked.current = restore.seq;
    const put = () => {
      focusNext.current = currentMode !== 'preview';
      readFor.current = 0;
      doc.writeOver(asText(restore.base), restore.body);
      setRestores((count) => count + 1);
      onRestoreDone();
    };
    if (!doc.dirty || doc.content === toLF(restore.body)) {
      put();
      return;
    }
    void confirm({ title: t('threadReferences.note.history.replaceTitle'), confirmLabel: t('threadReferences.note.history.replace'), danger: true })
      .then((yes) => {
        if (!mounted.current) return;
        if (yes) put();
        else onRestoreDone();
      });
  }, [restore, doc.document, doc.loading, doc.saving]);

  const selectMode = (value: MarkdownViewMode) => {
    setMode(value);
    writeMarkdownViewMode(value);
  };
  const reload = async () => {
    const yes = await confirm({ title: t('threadReferences.note.reloadTitle'), confirmLabel: t('threadReferences.note.reload'), danger: true });
    if (yes && mounted.current) void doc.reload();
  };
  const stop = async () => {
    if (doc.dirty && !await confirm({ title: t('threadReferences.note.discardTitle'), confirmLabel: t('threadReferences.note.discard'), danger: true })) return;
    if (mounted.current) onClose();
  };
  const change = (value: string) => {
    // What was copied is no longer what is there.
    setCopied(null);
    doc.change(value);
  };
  const copy = () => { void copyText(doc.content).then(() => setCopied(true), () => setCopied(false)); };
  const copyButton = <Button size="sm" onClick={copy}>{t(copied ? 'threadReferences.note.copied' : 'threadReferences.note.copy')}</Button>;
  const status = doc.saving ? t('files:editor.saving') : doc.dirty ? t('files:editor.unsaved') : doc.saved ? t('files:editor.saved') : '';
  const options: Array<{ value: MarkdownViewMode; label: string }> = [
    { value: 'source', label: t('threadReferences.note.write') },
    ...(narrow ? [] : [{ value: 'split' as const, label: t('threadReferences.note.split') }]),
    { value: 'preview', label: t('threadReferences.note.preview') },
  ];

  return (
    <div className="note-editor" ref={root} onCompositionStart={() => compose(true)} onCompositionEnd={() => compose(false)}
      onKeyDown={(event) => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); save(); } }}
    >
      <div className="note-bar">
        <SegmentedToggle options={options} value={currentMode} onChange={selectMode} ariaLabel={t('threadReferences.note.viewMode')} />
        <span className="note-status" role="status" aria-live="polite">{status}</span>
        <div className="note-actions">
          <Button size="sm" variant="ghost" disabled={doc.saving} onClick={() => void stop()}>{t('threadReferences.note.stop')}</Button>
          <Button size="sm" variant="primary" disabled={!canSave} onClick={() => save()} title={`${t('files:editor.save')} (Ctrl+S)`}>
            {doc.saving ? t('files:editor.saving') : t('files:editor.save')}
          </Button>
        </div>
      </div>
      {conflict && (
        <Notice tone="warning" role="alert" action={(
          <div className="note-notice-actions">
            <Button size="sm" onClick={() => setDiff(true)}>{t('files:editor.diff')}</Button>
            <Button size="sm" disabled={doc.saving || doc.loading} onClick={() => void reload()}>{t('threadReferences.note.reload')}</Button>
            <Button size="sm" variant="danger" disabled={!sendable} onClick={() => save(true)}>{t('threadReferences.note.overwrite')}</Button>
          </div>
        )}>{t('threadReferences.note.conflict', { version: conflict.version })}</Notice>
      )}
      {changedElsewhere && <Notice tone="info">{t('threadReferences.note.changed', { version: latest!.version })}</Notice>}
      {closed && <Notice tone="warning" role="alert" action={copyButton}>{t(gone ? 'threadReferences.note.gone' : 'threadReferences.note.archived')}</Notice>}
      {doc.error && (
        <Notice tone="danger" role="alert" action={(
          <div className="note-notice-actions">
            {doc.document && !closed && copyButton}
            {/* Reading again is offered only where it takes nothing away. */}
            {!doc.loading && (!doc.document || (newer && !doc.dirty)) && (
              <Button size="sm" onClick={() => void (doc.document ? readNewer() : doc.reload())}>{t('threadReferences.retry')}</Button>
            )}
          </div>
        )}>{doc.error}</Notice>
      )}
      {copied === false && <p className="reference-error" role="alert">{t('threadReferences.note.copyFailed')}</p>}
      {doc.loading && <LoadingState />}
      {!doc.loading && doc.document && (
        <div className="note-panes">
          {currentMode !== 'preview' && (
            <div className="note-pane" aria-label={t('threadReferences.note.body')} role="group">
              <Suspense fallback={<LoadingState />}>
                <CodeEditorView key={`${doc.loadRevision}:${restores}`} value={doc.content} language="markdown" onChange={change} onSave={() => save()}
                  onInsertReady={(insert) => {
                    insertRef.current = insert;
                    if (!insert || !focusNext.current) return;
                    focusNext.current = false;
                    root.current?.querySelector<HTMLElement>('.cm-content')?.focus();
                  }}
                />
              </Suspense>
            </div>
          )}
          {currentMode !== 'source' && (
            <div className="note-pane note-preview" tabIndex={0} role="group" aria-label={t('threadReferences.note.preview')}>
              {/* Written by agents too: nothing is fetched to show it. */}
              <MarkdownRenderer content={doc.content} remoteImageLabel={(url) => t('threadReferences.note.loadImage', { url })} />
            </div>
          )}
        </div>
      )}
      {!mobile && currentMode !== 'preview' && <p className="reference-hint">{t('threadReferences.note.tabHint')}</p>}
      {NOTE_MAX - length <= COUNT_FROM && (
        <p className={over ? 'reference-error' : 'reference-hint'} aria-live="polite">
          {over ? t('threadReferences.note.over', { max: NOTE_MAX.toLocaleString(), count: length - NOTE_MAX })
            : t('threadReferences.note.left', { count: NOTE_MAX - length })}
        </p>
      )}
      {mobile && keyboardVisible && currentMode === 'source' && <MarkdownKeyRow onInsert={(value) => insertRef.current?.(value)} />}
      {diff && conflict && (
        <LineDiffView lines={lineDiff(conflict.content, doc.content)} mobile={mobile} markUnusual
          leftLabel={t('threadReferences.note.theirs', { version: conflict.version })} rightLabel={t('threadReferences.note.mine')}
          onClose={() => setDiff(false)}
        />
      )}
    </div>
  );
}
