import { lazy, Suspense, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui';
import { Icon } from '../ui/Icon';
import { Overlay } from '../ui/Overlay';
import { PreviewErrorBoundary } from '../preview/PreviewErrorBoundary';
import { ViewerLoading, ViewerUnavailable } from '../preview/ViewerStates';
import { saveUrl, useMedia } from './mediaScope';
import type { AttachmentPreviewKind } from './previewKind';
import type { MediaBlock } from './transcriptTypes';

const DocxView = lazy(() => import('../preview/DocxView').then((module) => ({ default: module.DocxView })));
const PptxView = lazy(() => import('../preview/PptxView').then((module) => ({ default: module.PptxView })));

const BLOB_TYPES: Partial<Record<AttachmentPreviewKind, string>> = { pdf: 'application/pdf', text: 'text/plain' };

/** The bytes (or the text) behind a blob URL; null until they are read. */
function useContent<T>(url: string, read: (response: Response) => Promise<T>): { content: T | null; failed: boolean } {
  const [state, setState] = useState<{ content: T | null; failed: boolean }>({ content: null, failed: false });
  useEffect(() => {
    let active = true;
    fetch(url).then(read)
      .then((content) => { if (active) setState({ content, failed: false }); })
      .catch(() => { if (active) setState({ content: null, failed: true }); });
    return () => { active = false; };
    // `read` is one of the two module functions below: the URL is what changes.
  }, [url]);
  return state;
}

const asText = (response: Response) => response.text();
const asBytes = async (response: Response) => new Uint8Array(await response.arrayBuffer());

function TextContent({ url }: { url: string }) {
  const { t } = useTranslation('files');
  const { content, failed } = useContent(url, asText);
  if (failed) return <ViewerUnavailable title={t('preview.loadError')} />;
  if (content === null) return <ViewerLoading />;
  return <pre className="media-preview-text" tabIndex={0}>{content}</pre>;
}

function OfficeContent({ url, kind }: { url: string; kind: 'docx' | 'pptx' }) {
  const { t } = useTranslation('files');
  const { content, failed } = useContent(url, asBytes);
  if (failed) return <ViewerUnavailable title={t('preview.loadError')} />;
  if (content === null) return <ViewerLoading />;
  return kind === 'docx' ? <DocxView bytes={content} /> : <PptxView bytes={content} />;
}

function Content({ url, kind, name }: { url: string; kind: AttachmentPreviewKind; name: string }) {
  if (kind === 'pdf') return <iframe src={url} title={name} className="viewer-frame" />;
  if (kind === 'video') return <video src={url} controls />;
  if (kind === 'audio') return <audio src={url} controls />;
  if (kind === 'text') return <TextContent url={url} />;
  return <OfficeContent url={url} kind={kind} />;
}

/** An attached file, shown read only: it is opened with the viewers of the file preview, and never written. */
export default function AttachmentPreviewDialog({ file, kind, onClose }: { file: MediaBlock; kind: AttachmentPreviewKind; onClose: () => void }) {
  const { t } = useTranslation('transcript');
  const { t: tFiles } = useTranslation('files');
  const titleId = useId();
  const { load, retry } = useMedia(file.mediaId, BLOB_TYPES[kind] ?? 'application/octet-stream', true);

  return (
    <Overlay open onClose={onClose} labelledBy={titleId} maxWidth={960}>
      <div className="media-lightbox">
        <div className="media-lightbox-bar">
          <h2 id={titleId} className="media-lightbox-title">{file.name}</h2>
          <Button size="sm" disabled={load.status !== 'ready'} onClick={() => load.status === 'ready' && saveUrl(load.url, file.name)}>
            <Icon name="download" size={14} />
            {t('media.save')}
          </Button>
          <Button size="sm" variant="ghost" onClick={onClose} aria-label={t('media.close')}><Icon name="close" size={14} /></Button>
        </div>
        <div className="media-preview">
          {load.status === 'loading' && <ViewerLoading />}
          {load.status === 'error' && (
            <div className="media-tile-state" role="status">
              <span>{t(`media.failure.${load.reason}`)}</span>
              <Button size="sm" onClick={retry}>{t('media.retry')}</Button>
            </div>
          )}
          {load.status === 'ready' && (
            <PreviewErrorBoundary key={load.url} fallback={<ViewerUnavailable title={tFiles('preview.loadError')} />}>
              <Suspense fallback={<ViewerLoading />}><Content url={load.url} kind={kind} name={file.name} /></Suspense>
            </PreviewErrorBoundary>
          )}
        </div>
      </div>
    </Overlay>
  );
}
