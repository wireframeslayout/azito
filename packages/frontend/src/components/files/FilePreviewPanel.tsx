import { useMemo } from 'react';
import { ServerFilesBackend } from './backend/ServerFilesBackend';
import { TextFileEditor } from './TextFileEditor';
import { filePreviewKind } from '../preview/filePreviewKind';
import { isImageOrPdf, ServerImagePdfViewer } from '../preview/ImagePdfViewer';
import { PreviewSwitch } from '../preview/PreviewSwitch';
import { useServerViewerFile } from '../preview/useViewerFile';

interface FilePreviewPanelProps {
  serverName: string;
  filePath: string;
  projectId?: number;
  initialLine?: number;
  onDirtyChange?: (dirty: boolean) => void;
}

export function FilePreviewPanel({ serverName, filePath, projectId, initialLine, onDirtyChange }: FilePreviewPanelProps) {
  const backend = useMemo(() => new ServerFilesBackend(serverName, projectId), [serverName, projectId]);
  const file = useServerViewerFile(backend, serverName, filePath);
  if (isImageOrPdf(filePath)) return <ServerImagePdfViewer file={file} serverName={serverName} path={filePath} />;
  const kind = filePreviewKind(filePath);
  if (kind !== 'other' && !(kind === 'csv' && projectId == null)) return <PreviewSwitch backend={backend} path={filePath} file={file} onDirtyChange={onDirtyChange} />;
  return <TextFileEditor backend={backend} path={filePath} file={file} initialLine={initialLine} onDirtyChange={onDirtyChange} />;
}
