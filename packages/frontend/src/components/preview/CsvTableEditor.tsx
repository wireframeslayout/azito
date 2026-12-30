import { useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useConfirm } from '../../hooks/useConfirm';
import ContextMenu, { useContextMenu, type ContextMenuItem } from '../ContextMenu';
import type { BinaryFilesBackend } from '../files/backend/FilesBackend';
import { Button, Notice } from '../ui';
import { Icon } from '../ui/Icon';
import type { CsvDocument } from './csvCodec';
import { addColumn, addRow, columnCount, deleteColumn, deleteRow, MAX_COLUMNS, MAX_ROWS, setCell } from './csvTableOps';
import { DataGrid } from './DataGrid';
import { useBinaryFileDocument } from './useBinaryFileDocument';
import { useCsvTable } from './useCsvTable';
import { ViewerFrame, ViewerLoading, ViewerUnavailable } from './ViewerStates';
import type { ViewerFile } from './viewerTypes';
import { CopyTextButton } from '../files/CopyTextButton';
import { lineEndingLabel } from '../files/lineEndingLabel';
import { useConfirmUnifiedEnding } from '../files/useConfirmUnifiedEnding';
import { toLF } from '../../utils/lineEndings';

interface Props { backend: BinaryFilesBackend; path: string; file: ViewerFile; onDirtyChange?: (dirty: boolean) => void }
const PAGE_SIZE = 100;
const DELIMITERS = [',', '\t', ';', '|'];

export function CsvTableEditor({ backend, path, file, onDirtyChange }: Props) {
  const { t } = useTranslation('files');
  const confirm = useConfirm();
  const mayWrite = useConfirmUnifiedEnding();
  const context = useContextMenu();
  const document = useBinaryFileDocument(backend, path, onDirtyChange);
  const [mode, setMode] = useState<'table' | 'text'>('table');
  const [requestedPage, setPage] = useState(0);
  const [selected, setSelected] = useState({ row: 0, column: 0 });
  const [restoreCount, setRestoreCount] = useState(0);
  const { table, parseError, invalidUtf8, parsing, canSave, update, editText, savedText, restoreEndings } = useCsvTable(document, path, restoreCount);

  const text = () => toLF(new TextDecoder().decode(document.bytes ?? new Uint8Array()));
  const save = (force = false) => { if (canSave.current) mayWrite(savedText, text(), () => { restoreEndings(); void document.save(force); }); };
  const onKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      if (document.dirty) save();
    }
  };

  if (document.loading) return <ViewerFrame file={file}><ViewerLoading /></ViewerFrame>;
  if ((document.error || parseError) && !table) {
    const title = t(document.error === 'preview_too_large' ? 'office.tooLarge' : invalidUtf8 ? 'office.invalidUtf8' : 'preview.loadError');
    return <ViewerFrame file={file}><ViewerUnavailable title={title} onDownload={file.download} /></ViewerFrame>;
  }
  if (!table) return <ViewerFrame file={file}><ViewerLoading /></ViewerFrame>;

  const columns = columnCount(table);
  const locked = table.truncated;
  // Rows and columns are not changed while the table lags behind the text: the edit of the text would be lost.
  const fixed = locked || parsing || parseError;
  const pages = Math.max(1, Math.ceil(table.rows.length / PAGE_SIZE));
  // Restoring or deleting can leave fewer pages than the one shown.
  const page = Math.min(requestedPage, pages - 1);
  const cursor = { row: Math.min(selected.row, table.rows.length - 1), column: Math.min(selected.column, columns - 1) };
  const removeRow = (row: number) => { void update(deleteRow(table, row)); };
  const structureItems = (row: number, column: number): ContextMenuItem[] => [
    { label: t('office.addRow'), icon: <Icon name="plus" size={16} />, disabled: fixed || table.rows.length >= MAX_ROWS, onClick: () => void update(addRow(table)) },
    { label: t('office.addColumn'), icon: <Icon name="plus" size={16} />, disabled: fixed || columns >= MAX_COLUMNS, onClick: () => void update(addColumn(table)) },
    { label: t('office.deleteRow', { row: row + 1 }), icon: <Icon name="trash" size={16} />, danger: true, disabled: fixed || table.rows.length <= 1, onClick: () => removeRow(row) },
    { label: t('office.deleteColumn', { column: column + 1 }), icon: <Icon name="trash" size={16} />, danger: true, disabled: fixed || columns <= 1, onClick: () => void update(deleteColumn(table, column)) },
  ];
  const restore = async () => {
    if (!await confirm({ title: t('editor.restoreConfirm'), confirmLabel: t('editor.restore'), danger: true })) return;
    if (document.restore()) setRestoreCount((count) => count + 1);
  };
  const delimiterName = (value: CsvDocument['delimiter']) => value === '\t' ? t('office.tab') : value;
  const menuItems: ContextMenuItem[] = [
    { label: t('editor.restore'), icon: <Icon name="history" size={16} />, disabled: !document.dirty || document.saving || document.conflict !== undefined, onClick: () => void restore() },
    ...structureItems(cursor.row, cursor.column),
    ...DELIMITERS.map((delimiter) => ({ label: `${t('office.delimiter')}: ${delimiterName(delimiter)}`, selected: table.delimiter === delimiter, disabled: fixed, onClick: () => { if (table.delimiter !== delimiter) void update({ ...table, delimiter }); } })),
  ];
  const openCellMenu = (event: MouseEvent<HTMLInputElement>, row: number, column: number) => {
    event.preventDefault();
    setSelected({ row, column });
    const rect = event.currentTarget.getBoundingClientRect();
    // The menu key reports no pointer position: open under the cell instead.
    const keyboard = event.clientX === 0 && event.clientY === 0;
    context.showAt(keyboard ? rect.left : event.clientX, keyboard ? rect.bottom : event.clientY, structureItems(row, column), { label: t('office.tableActions') });
  };
  const details = [
    { label: t('viewer.info.format'), value: /\.tsv$/i.test(path) ? 'TSV' : 'CSV' },
    { label: t('viewer.info.encoding'), value: table.bom ? t('office.utf8Bom') : 'UTF-8' },
    { label: t('viewer.info.lineEnding'), value: lineEndingLabel(savedText, t) },
    { label: t('viewer.info.lines'), value: t('editor.lineCount', { count: table.rows.length }) },
  ];

  return (
    <ViewerFrame onKeyDown={onKeyDown} file={file} dirty={document.dirty} details={details} menuItems={menuItems}
        view={{ label: t('office.viewMode'), options: [{ value: 'table', label: t('office.tableView') }, { value: 'text', label: t('office.textView') }], value: mode, onChange: (value) => setMode(value as 'table' | 'text') }}
        actions={document.dirty && <Button size="sm" variant="primary" disabled={document.saving || locked || parseError || parsing} onClick={() => save()} title={`${t('office.save')} (Ctrl+S)`}>{document.saving ? t('editor.saving') : t('office.save')}</Button>}>
        {document.error && <Notice tone="danger" role="alert" style={{ margin: 'var(--space-2)' }}>{t('office.saveError')}</Notice>}
        {parseError && <Notice tone="danger" role="alert" style={{ margin: 'var(--space-2)' }}>{t('preview.loadError')}</Notice>}
        {locked && <Notice tone="info" style={{ margin: 'var(--space-2)' }}>{t('office.truncated')}</Notice>}
        {document.conflict !== undefined && <Notice tone="warning" role="alert" style={{ margin: 'var(--space-2)' }} action={<div className="viewer-notice-actions">
          {!document.gone && <Button size="sm" onClick={() => void document.reload()}>{t('office.reload')}</Button>}
          {document.gone !== 'lost' && <Button size="sm" variant="danger" disabled={locked || parsing || parseError} onClick={() => save(true)}>{t(document.gone ? 'editor.recreate' : 'office.overwrite')}</Button>}
          {document.gone === 'lost' && <CopyTextButton text={new TextDecoder().decode(document.bytes ?? new Uint8Array())} />}
        </div>}>{t(document.gone === 'lost' ? 'editor.goneLost' : document.gone ? 'editor.gone' : 'office.conflict')}</Notice>}
        {document.bytes?.length === 0 && <p role="status" className="viewer-note">{t('office.empty')}</p>}
        {mode === 'text'
          ? <textarea className="csv-text" aria-label={t('office.textView')} value={text()} readOnly={locked} spellCheck={false} onChange={(event) => editText(event.target.value)} />
          : <div className="csv-scroll"><DataGrid rows={table.rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)} rowOffset={page * PAGE_SIZE} columns={columns} disabled={locked} onSelect={(row, column) => setSelected({ row, column })} onChange={(row, column, value) => void update(setCell(table, row, column, value))} onCellMenu={openCellMenu} /></div>}
        {mode === 'table' && pages > 1 && <nav className="viewer-pager" aria-label={t('office.pages')}>
          <Button size="sm" variant="ghost" disabled={page === 0} onClick={() => setPage(page - 1)}>{t('office.previous')}</Button>
          <span>{page + 1} / {pages}</span>
          <Button size="sm" variant="ghost" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>{t('office.next')}</Button>
        </nav>}
        {context.menu && <ContextMenu menu={context.menu} onClose={context.hide} />}
    </ViewerFrame>
  );
}
