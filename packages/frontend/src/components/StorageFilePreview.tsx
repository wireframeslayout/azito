import { useMemo } from 'react';
import { StorageFilesBackend } from './files/backend/StorageFilesBackend';
import { TextFileEditor } from './files/TextFileEditor';
import { filePreviewKind } from './preview/filePreviewKind';
import { isImageOrPdf, StorageImagePdfViewer } from './preview/ImagePdfViewer';
import { PreviewSwitch } from './preview/PreviewSwitch';
import { useStorageViewerFile } from './preview/useViewerFile';

interface StorageFilePreviewProps {
  projectId: number;
  filename: string;
  originalName: string;
  onDirtyChange?: (dirty: boolean) => void;
}

export default function StorageFilePreview({ projectId, filename, originalName, onDirtyChange }: StorageFilePreviewProps) {
  const backend = useMemo(() => new StorageFilesBackend(projectId), [projectId]);
  const file = useStorageViewerFile(backend, projectId, filename, originalName);
  if (isImageOrPdf(originalName)) return <StorageImagePdfViewer key={filename} file={file} projectId={projectId} path={filename} />;
  if (filePreviewKind(originalName) !== 'other') return <PreviewSwitch backend={backend} path={filename} file={file} onDirtyChange={onDirtyChange} />;
  return <TextFileEditor backend={backend} path={filename} file={file} onDirtyChange={onDirtyChange} />;
}
