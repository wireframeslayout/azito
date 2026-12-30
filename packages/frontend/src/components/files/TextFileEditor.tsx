import { lazy, Suspense, useRef, useState } from 'react';
import { useVirtualKeyboard } from '../../hooks/useVirtualKeyboard';
import { useTranslation } from 'react-i18next';
import { useConfirm } from '../../hooks/useConfirm';
import { useIsMobile } from '../../hooks/useIsMobile';
import { lineDiff, type DiffLine } from '../../utils/lineDiff';
import MarkdownRenderer from '../MarkdownRenderer';
import { LineDiffView } from './LineDiffView';
import { MarkdownKeyRow } from './MarkdownKeyRow';
import { Button, LoadingState, Notice } from '../ui';
import { Icon } from '../ui/Icon';
import { ViewerBar } from '../preview/ViewerBar';
import type { ViewerFile } from '../preview/viewerTypes';
import type { FilesBackend, TextUnavailable } from './backend/FilesBackend';
import { useTextFileDocument } from './useTextFileDocument';
import { CopyTextButton } from './CopyTextButton';

const CodeEditorView = lazy(() => import('../editor/CodeEditorView'));
const EditorStatusBar = lazy(() => import('../editor/EditorStatusBar'));
type Mode = 'source' | 'preview' | 'split';

interface TextFileEditorProps {
  backend: FilesBackend;
  path: string;
  file: ViewerFile;
  initialLine?: number;
  onDirtyChange?: (dirty: boolean) => void;
}

export function TextFileEditor({ backend, path, file, initialLine, onDirtyChange }: TextFileEditorProps) {
  const { t } = useTranslation('files');
  const mobile = useIsMobile();
  const confirm = useConfirm();
  const keyboardVisible = useVirtualKeyboard();
  const insertRef = useRef<((text: string) => void) | null>(null);
  const [mode, setMode] = useState<Mode>(() => {
    const value = localStorage.getItem('azito-md-view-mode');
    return value === 'source' || value === 'split' || value === 'preview' ? value : 'preview';
  });
  const [vim, setVim] = useState(() => !mobile && localStorage.getItem('azito-editor-vim-mode') === 'true');
  const [vimDisplay, setVimDisplay] = useState('');
  const [cursor, setCursor] = useState({ line: initialLine ?? 1, col: 1 });
  const [restoreCount, setRestoreCount] = useState(0);
  const [diff, setDiff] = useState<DiffLine[] | null | undefined>(undefined);
  const doc = useTextFileDocument(backend, path, onDirtyChange);
  const currentMode = mobile && mode === 'split' ? 'source' : mode;
  const markdown = doc.document?.language === 'markdown';
  const options: Array<{ value: Mode; label: string }> = [
    { value: 'source', label: t('explorer.sourceView') },
    ...(!mobile ? [{ value: 'split' as const, label: t('explorer.splitView') }] : []),
    { value: 'preview', label: t('explorer.previewView') },
  ];
  const selectMode = (value: Mode) => { setMode(value); localStorage.setItem('azito-md-view-mode', value); };
  const showDiff = () => setDiff(doc.conflict?.kind === 'text' ? lineDiff(doc.conflict.content, doc.content) : null);
  const unavailableText = (value: TextUnavailable): string => t(`editor.unavailable.${value.code}`);
  const conflictKey = doc.gone === 'lost' ? 'editor.goneLost' : doc.gone ? 'editor.gone' : 'editor.conflict';
  const canSave = doc.dirty && !doc.saving && doc.conflict === undefined;
  const save = () => { if (canSave) void doc.save(); };
  const restore = async () => {
    if (await confirm({ title: t('editor.restoreConfirm'), confirmLabel: t('editor.restore'), danger: true }) && doc.restore()) setRestoreCount((count) => count + 1);
  };
  const restoreItem = { label: t('editor.restore'), icon: <Icon name="history" size={16} />, disabled: !doc.dirty || doc.saving || doc.conflict !== undefined, onClick: () => void restore() };
  const details = doc.document ? [
    { label: t('viewer.info.format'), value: t(`editor.languages.${doc.document.language}`, { defaultValue: doc.document.language }) },
    { label: t('viewer.info.encoding'), value: 'UTF-8' },
    { label: t('viewer.info.lines'), value: t('editor.lineCount', { count: doc.content.split('\n').length }) },
  ] : [];
  const editor = <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
    <div style={{ flex: 1, minHeight: 0 }}><Suspense fallback={<LoadingState />}><CodeEditorView key={restoreCount} value={doc.content} language={doc.document?.language ?? 'text'} initialLine={initialLine} vimMode={vim} onChange={doc.change} onSave={save} onInsertReady={(insert) => { insertRef.current = insert; }} onCursorChange={(line, col) => setCursor({ line, col })} onVimModeDisplay={setVimDisplay} /></Suspense></div>
    <Suspense fallback={null}><EditorStatusBar line={cursor.line} col={cursor.col} vimModeDisplay={vimDisplay} vimEnabled={vim} onVimToggle={() => setVim((previous) => { localStorage.setItem('azito-editor-vim-mode', String(!previous)); return !previous; })} saveStatus={doc.conflict !== undefined ? 'conflict' : doc.saving ? 'saving' : doc.dirty ? 'dirty' : doc.saved ? 'saved' : 'clean'} /></Suspense>
  </div>;
  return (
    <div className="viewer" onKeyDown={(event) => { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); save(); } }} style={{ position: 'relative' }}>
      <ViewerBar file={file} dirty={doc.dirty} details={details} menuItems={doc.document ? [restoreItem] : []}
        view={markdown ? { label: t('editor.viewMode'), options, value: currentMode, onChange: (value) => selectMode(value as Mode) } : undefined}
        actions={doc.dirty && <Button size="sm" variant="primary" disabled={!canSave} onClick={save} title={`${t('editor.save')} (Ctrl+S)`}>{doc.saving ? t('editor.saving') : t('editor.save')}</Button>} />
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{doc.conflict !== undefined ? t(conflictKey) : doc.saving ? t('editor.saving') : doc.dirty ? t('editor.unsaved') : doc.saved ? t('editor.saved') : ''}</div>
      {doc.conflict !== undefined && <Notice tone="warning" style={{ margin: 'var(--space-2)', flexShrink: 0 }} sub={doc.gone ? undefined : doc.conflict === null ? t('editor.latestUnavailable') : doc.conflict.kind === 'unavailable' ? unavailableText(doc.conflict) : undefined}
        action={<div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
          {/* Nothing to compare with or to read again once the file is gone. */}
          {!doc.gone && <Button size="sm" onClick={showDiff}>{t('editor.diff')}</Button>}
          {!doc.gone && <Button size="sm" disabled={doc.saving} onClick={async () => { if (await confirm({ title: t('editor.discardConfirm'), confirmLabel: t('editor.reload'), danger: true })) void doc.reload(); }}>{t('editor.reload')}</Button>}
          {doc.gone !== 'lost' && <Button size="sm" variant="danger" disabled={doc.saving} onClick={() => void doc.save(true)}>{t(doc.gone ? 'editor.recreate' : 'editor.overwrite')}</Button>}
          {doc.gone === 'lost' && <CopyTextButton text={doc.content} />}
        </div>}>{t(conflictKey)}</Notice>}
      {doc.unavailable && <Notice tone="warning" style={{ margin: 'var(--space-2)', flexShrink: 0 }}
        action={<div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
          <Button size="sm" onClick={file.download}>{t('explorer.download')}</Button>
          <Button size="sm" variant="ghost" onClick={() => void doc.reload()}>{t('editor.retry')}</Button>
        </div>}>{unavailableText(doc.unavailable)}</Notice>}
      {doc.error && <div role="alert" style={{ margin: 'var(--space-2)', flexShrink: 0 }}><Notice tone="danger" action={(!doc.document && !doc.loading) ? <Button size="sm" onClick={() => void doc.reload()}>{t('editor.retry')}</Button> : undefined}>{doc.error}</Notice></div>}
      {doc.loading && <LoadingState />}
      {!doc.loading && doc.document && <div style={{ flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' }}>
        {(!markdown || currentMode !== 'preview') && <div style={{ flex: 1, minWidth: 0, overflow: 'hidden' }}>{editor}</div>}
        {markdown && currentMode !== 'source' && <div tabIndex={0} className="text-file-preview" style={{ flex: 1, minWidth: 0, overflow: 'auto', padding: 'var(--space-4)' }}><MarkdownRenderer content={doc.content} /></div>}
      </div>}
      {mobile && keyboardVisible && markdown && currentMode === 'source' && <MarkdownKeyRow onInsert={(value) => insertRef.current?.(value)} />}
      {diff !== undefined && <LineDiffView lines={diff} mobile={mobile} onClose={() => setDiff(undefined)} />}
    </div>
  );
}
