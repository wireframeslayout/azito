import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiAt } from '../../api/contractClient';
import { useBlobUrl } from '../../hooks/useBlobUrl';
import { storageRawPath } from '../storage/storageFiles';
import { ViewerFrame, ViewerLoading, ViewerUnavailable } from './ViewerStates';
import type { ViewerFile } from './viewerTypes';

const MIME: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon', pdf: 'application/pdf',
};
const mimeFromName = (name: string): string => MIME[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';

export const isImageOrPdf = (name: string): boolean => /\.(png|jpe?g|gif|svg|webp|ico|bmp|pdf)$/i.test(name);

interface ViewProps { file: ViewerFile; url: string | null; error: string | null }

function ImagePdfView({ file, url, error }: ViewProps) {
  const pdf = /\.pdf$/i.test(file.name);
  return (
    <ViewerFrame file={file}>
      {error ? <ViewerUnavailable title={error} onDownload={file.download} />
        : !url ? <ViewerLoading />
          : pdf ? <iframe src={url} title={file.name} className="viewer-frame" />
            : <div className="viewer-image"><img src={url} alt={file.name} /></div>}
    </ViewerFrame>
  );
}

export function StorageImagePdfViewer({ file, projectId, path }: { file: ViewerFile; projectId: number; path: string }) {
  const { t } = useTranslation('files');
  const { url, state } = useBlobUrl(storageRawPath(projectId, path), mimeFromName(file.name));
  return <ImagePdfView file={file} url={url} error={state === 'error' ? t('preview.loadError') : null} />;
}

interface MediaContent { mimeType: string; base64: string; error?: string }

export function ServerImagePdfViewer({ file, serverName, path }: { file: ViewerFile; serverName: string; path: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setUrl(null); setError(null);
    (callApiAt('GET /api/servers/:name/files/content', `/servers/${encodeURIComponent(serverName)}/files/content?path=${encodeURIComponent(path)}`) as Promise<unknown> as Promise<MediaContent>)
      .then((result) => {
        if (!active) return;
        if (result.error) setError(result.error);
        else setUrl(`data:${result.mimeType};base64,${result.base64}`);
      })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { active = false; };
  }, [serverName, path]);
  return <ImagePdfView file={file} url={url} error={error} />;
}
