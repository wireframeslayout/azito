import { lazy, Suspense, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { BinaryFilesBackend } from '../files/backend/FilesBackend';
import { filePreviewKind } from './filePreviewKind';
import { useBinaryFileDocument } from './useBinaryFileDocument';
import { PreviewErrorBoundary } from './PreviewErrorBoundary';
import { ViewerFrame, ViewerLoading, ViewerUnavailable } from './ViewerStates';
import type { ViewerFile } from './viewerTypes';

const CsvTableEditor = lazy(() => import('./CsvTableEditor').then((module) => ({ default: module.CsvTableEditor })));
const XlsxSheetEditor = lazy(() => import('./XlsxSheetEditor').then((module) => ({ default: module.XlsxSheetEditor })));
const DocxView = lazy(() => import('./DocxView').then((module) => ({ default: module.DocxView })));
const PptxView = lazy(() => import('./PptxView').then((module) => ({ default: module.PptxView })));
const MediaView = lazy(() => import('./MediaView').then((module) => ({ default: module.MediaView })));

interface Props { backend: BinaryFilesBackend; path: string; file: ViewerFile; onDirtyChange?: (dirty: boolean) => void }

function OfficeView({ backend, path, file, kind }: Omit<Props, 'onDirtyChange'> & { kind: 'docx' | 'pptx' }) {
  const { t } = useTranslation('files');
  const doc = useBinaryFileDocument(backend, path);
  if (doc.loading) return <ViewerLoading />;
  if (doc.error || !doc.bytes) return <ViewerUnavailable title={t(doc.error === 'preview_too_large' ? 'office.tooLarge' : 'preview.loadError')} onDownload={file.download} />;
  if (!doc.bytes.length) return <ViewerUnavailable title={t('office.empty')} />;
  return kind === 'docx' ? <DocxView bytes={doc.bytes} /> : <PptxView bytes={doc.bytes} />;
}

export function PreviewSwitch({ backend, path, file, onDirtyChange }: Props) {
  const { t } = useTranslation('files');
  const kind = filePreviewKind(file.name);
  const frame = (content: ReactNode) => <ViewerFrame file={file}>{content}</ViewerFrame>;
  // The editors draw their own bar (it holds their state); the views below share this one.
  const body = kind === 'csv' ? <CsvTableEditor backend={backend} path={path} file={file} onDirtyChange={onDirtyChange} />
    : kind === 'xlsx' ? <XlsxSheetEditor backend={backend} path={path} file={file} onDirtyChange={onDirtyChange} />
      : frame(<>
        {(kind === 'docx' || kind === 'pptx') && <OfficeView backend={backend} path={path} file={file} kind={kind} />}
        {(kind === 'video' || kind === 'audio') && <MediaView backend={backend} path={path} type={kind} />}
        {kind === 'legacy' && <ViewerUnavailable title={t('office.legacy')} onDownload={file.download} />}
      </>);
  return (
    <PreviewErrorBoundary key={`${backend.source}:${path}`} fallback={frame(<ViewerUnavailable title={t('preview.loadError')} onDownload={file.download} />)}>
      <Suspense fallback={frame(<ViewerLoading />)}>{body}</Suspense>
    </PreviewErrorBoundary>
  );
}
