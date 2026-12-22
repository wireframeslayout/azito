import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Workbook, type WorkbookInstance } from '@fortune-sheet/react';
import fortuneStyles from '@fortune-sheet/react/dist/index.css?inline';
import { transformFortuneToExcel } from '@corbe30/fortune-excel';
import { useConfirm } from '../../hooks/useConfirm';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import ConfirmDialog from '../ConfirmDialog';
import type { ContextMenuItem } from '../ContextMenu';
import type { BinaryFilesBackend } from '../files/backend/FilesBackend';
import { Button, Notice } from '../ui';
import { Icon } from '../ui/Icon';
import { useBinaryFileDocument } from './useBinaryFileDocument';
import { useXlsxSheets } from './useXlsxSheets';
import { ViewerFrame, ViewerLoading, ViewerUnavailable } from './ViewerStates';
import type { ViewerFile } from './viewerTypes';
import { requestRecalculation } from './xlsxRecalculate';
import { toCelldata, type Sheets } from './xlsxSheets';
import { xlsxThemeStyles } from './xlsxThemeStyles';

interface Props { backend: BinaryFilesBackend; path: string; file: ViewerFile; onDirtyChange?: (dirty: boolean) => void }

export function XlsxSheetEditor({ backend, path, file, onDirtyChange }: Props) {
  const { t } = useTranslation('files');
  const confirm = useConfirm();
  const mobile = useMediaQuery('(max-width: 767px)');
  const document = useBinaryFileDocument(backend, path, onDirtyChange);
  const { loaded, error } = useXlsxSheets(document.bytes, document.loadRevision);
  const workbook = useRef<WorkbookInstance>(null);
  const dirtyCallback = useRef(onDirtyChange);
  dirtyCallback.current = onDirtyChange;
  // What the saved file holds: its JSON tells whether there are changes, its sheets are what "discard" brings back.
  const baseline = useRef<string | null>(null);
  const savedSheets = useRef<Sheets | null>(null);
  const snapshot = useRef<{ text: string; sheets: Sheets } | null>(null);
  const exportingRef = useRef(false);
  const [view, setView] = useState<{ sheets: Sheets; key: number } | null>(null);
  const [editing, setEditing] = useState(false);
  const editingRef = useRef(false);
  editingRef.current = editing;
  const [askLosses, setAskLosses] = useState(false);
  const [oversized, setOversized] = useState(false);
  const [changed, setChanged] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(false);

  const show = (sheets: Sheets) => setView((previous) => ({ sheets: structuredClone(sheets), key: (previous?.key ?? 0) + 1 }));
  const markClean = () => { setChanged(false); dirtyCallback.current?.(false); };

  useEffect(() => {
    if (!loaded) { setView(null); return; }
    savedSheets.current = loaded.sheets;
    baseline.current = null;
    setEditing(false); setChanged(false); setOversized(false); setExportError(false);
    show(loaded.sheets);
  }, [loaded]);
  useEffect(() => { if (mobile) setAskLosses(false); }, [mobile]);
  useEffect(() => {
    if (!document.saved || !snapshot.current) return;
    baseline.current = snapshot.current.text;
    savedSheets.current = snapshot.current.sheets;
    markClean();
  }, [document.saved]);

  const onWorkbookChange = useCallback((next: Sheets) => {
    setOversized(next.some((sheet) => sheet.data?.some((row, r) => row.some((cell, c) => cell != null && (r >= 5000 || c >= 100)))));
    if (!editingRef.current) return;
    const text = JSON.stringify(next);
    snapshot.current = { text, sheets: toCelldata(next) };
    baseline.current ??= text;
    const dirty = baseline.current !== text;
    setChanged(dirty); dirtyCallback.current?.(dirty);
  }, []);

  const blocked = Boolean(loaded?.truncated) || oversized;
  const current = (): Sheets => toCelldata(workbook.current!.getAllSheets());
  const startEditing = () => {
    if (workbook.current) show(current());
    baseline.current = null; setEditing(true); setAskLosses(false);
  };
  const requestEditing = () => { if (loaded?.losses.length) setAskLosses(true); else startEditing(); };
  const finishEditing = () => { if (workbook.current) show(current()); setEditing(false); };
  const discard = async () => {
    if (!await confirm({ title: t('editor.restoreConfirm'), confirmLabel: t('office.discard'), danger: true })) return;
    if (document.conflict !== undefined) { await document.reload(); return; }
    document.restore();
    if (savedSheets.current) show(savedSheets.current);
    setEditing(false); setExportError(false); markClean();
  };
  const save = async (force = false) => {
    if (!workbook.current || blocked || exportingRef.current) return;
    exportingRef.current = true; setExporting(true);
    try {
      setExportError(false);
      const blob = await transformFortuneToExcel(workbook, undefined, false);
      const data = await blob.arrayBuffer();
      document.changeBytes(loaded?.uncomputed ? await requestRecalculation(data) : new Uint8Array(data));
      await document.save(force);
    } catch { setExportError(true); }
    finally { exportingRef.current = false; setExporting(false); }
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      if (editing && changed && !blocked) void save();
    }
  };

  if (error || (document.error && !view)) {
    const title = t(error === 'large' || document.error === 'preview_too_large' ? 'office.tooLarge' : 'preview.loadError');
    return <ViewerFrame file={file}><ViewerUnavailable title={title} onDownload={file.download} /></ViewerFrame>;
  }
  if (document.loading || !view) return <ViewerFrame file={file}><ViewerLoading /></ViewerFrame>;

  const actions = editing
    ? changed
      ? <>
        <Button size="sm" variant="ghost" disabled={exporting || document.saving} onClick={() => void discard()}>{t('office.discard')}</Button>
        <Button size="sm" variant="primary" disabled={blocked || exporting || document.saving || document.conflict !== undefined} onClick={() => void save()} title={`${t('office.save')} (Ctrl+S)`}>{exporting || document.saving ? t('editor.saving') : t('office.save')}</Button>
      </>
      : <Button size="sm" onClick={finishEditing}>{t('office.finishEditing')}</Button>
    : !mobile && <Button size="sm" disabled={blocked} onClick={requestEditing}>{t('office.edit')}</Button>;
  const menuItems: ContextMenuItem[] = [
    ...(changed ? [{ label: t('editor.restore'), icon: <Icon name="history" size={16} />, disabled: exporting || document.saving, onClick: () => void discard() }] : []),
    ...(mobile && !editing ? [{ label: t('office.editOnWideScreen'), icon: <Icon name="edit" size={16} />, disabled: true, onClick: () => {} }] : []),
  ];

  return (
    <ViewerFrame onKeyDown={onKeyDown} file={file} dirty={changed} actions={actions} menuItems={menuItems} details={[{ label: t('viewer.info.format'), value: 'Excel (XLSX)' }]}>
        {(document.error || exportError) && <Notice tone="danger" role="alert" style={{ margin: 'var(--space-2)' }}>{t('office.saveError')}</Notice>}
        {document.conflict !== undefined && <Notice tone="warning" role="alert" style={{ margin: 'var(--space-2)' }} action={<div className="viewer-notice-actions">
          <Button size="sm" onClick={() => void document.reload()}>{t('office.reload')}</Button>
          <Button size="sm" variant="danger" disabled={blocked} onClick={() => void save(true)}>{t('office.overwrite')}</Button>
        </div>}>{t('office.conflict')}</Notice>}
        {blocked && <p role="status" className="viewer-note">{t('office.truncated')}</p>}
        {editing && !blocked && <p role="status" className="viewer-note">{t('office.formatNote')}</p>}
        {/* Fortune-sheet assumes white paper: the cells stay white, its chrome takes the theme. */}
        <div className="xlsx-workbook">
          <style>{`@scope (.xlsx-workbook) { ${fortuneStyles} ${xlsxThemeStyles} }`}</style>
          <Workbook key={`${view.key}-${editing}`} ref={workbook} data={view.sheets} allowEdit={editing && !mobile && !exporting} showToolbar={editing} showFormulaBar={editing} onChange={onWorkbookChange} />
        </div>
      <ConfirmDialog open={askLosses} title={t('office.edit')} message={t('office.lossWarning', { losses: (loaded?.losses ?? []).map((loss) => t(`office.loss.${loss}`)).join(t('office.lossSeparator')) })} confirmLabel={t('office.edit')} confirmVariant="primary" onConfirm={startEditing} onCancel={() => setAskLosses(false)} />
    </ViewerFrame>
  );
}
