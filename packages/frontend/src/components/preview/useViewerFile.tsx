import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiAt } from '../../api/contractClient';
import { useToast } from '../../hooks/useToast';
import { useServerPath } from '../../hooks/useServerPath';
import type { FilesBackend } from '../files/backend/FilesBackend';
import { useFileDownload } from '../files/useFileDownload';
import { copyText, storageRawPath } from '../storage/storageFiles';
import { Icon } from '../ui/Icon';
import type { FileStat, ViewerFile } from './viewerTypes';

const baseName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
const parentOf = (path: string): string => path.slice(0, path.length - baseName(path).length).replace(/(?<=.)[\\/]$/, '');

async function statFromList(backend: FilesBackend, folder: string, matches: (path: string, name: string) => boolean): Promise<FileStat> {
  const entry = (await backend.list(folder)).find((item) => item.type === 'file' && matches(item.path, item.name));
  return { size: entry?.size, modified: entry?.lastModified };
}

export function useStorageViewerFile(backend: FilesBackend, projectId: number, path: string, name: string): ViewerFile {
  const { t } = useTranslation('files');
  const { showToast } = useToast();
  const download = useFileDownload(backend, path, name);
  const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
  const stat = useCallback(() => statFromList(backend, folder, (itemPath) => itemPath === path), [backend, folder, path]);
  const copyUrl = async () => {
    try {
      await copyText(`${window.location.origin}/api${storageRawPath(projectId, path)}`);
      showToast(t('preview.copiedUrl'));
    } catch { showToast(t('viewer.copyFailed')); }
  };
  const location = [t('viewer.storageRoot'), ...folder.split('/').filter(Boolean)].join(' / ');
  return {
    name,
    tooltip: `${location} / ${name}`,
    location,
    download: () => void download(),
    menuItems: [{ label: t('viewer.copyUrl'), icon: <Icon name="link" size={16} />, onClick: () => void copyUrl() }],
    stat,
  };
}

export function useServerViewerFile(backend: FilesBackend, serverName: string, path: string): ViewerFile {
  const { t } = useTranslation('files');
  const { showToast } = useToast();
  const pathApi = useServerPath(serverName);
  const name = pathApi ? pathApi.basename(path) : baseName(path);
  const location = pathApi ? pathApi.dirname(path) : parentOf(path);
  const download = useFileDownload(backend, path, name);
  // Asked directly: the backend's listing leaves dot files out.
  const stat = useCallback(async (): Promise<FileStat> => {
    const entries = await callApiAt('GET /api/servers/:name/files', `/servers/${encodeURIComponent(serverName)}/files?path=${encodeURIComponent(location)}&showHidden=true`);
    return { size: entries.find((entry) => entry.name === name)?.size };
  }, [serverName, location, name]);
  const openInEditor = async (editor: 'vscode' | 'zed') => {
    try {
      const result = await callApiAt('GET /api/servers/:name/editor-uri', `/servers/${encodeURIComponent(serverName)}/editor-uri?path=${encodeURIComponent(path)}&editor=${editor}`);
      if (result.uri) window.location.href = result.uri;
    } catch { showToast(t('viewer.openFailed')); }
  };
  const copyPath = async () => {
    try { await copyText(path); showToast(t('explorer.pathCopied')); }
    catch { showToast(t('viewer.copyFailed')); }
  };
  return {
    name,
    tooltip: path,
    location,
    download: () => void download(),
    menuItems: [
      { label: t('explorer.copyPath'), icon: <Icon name="copy" size={16} />, onClick: () => void copyPath() },
      { label: t('explorer.openInVsCode'), icon: <Icon name="external-link" size={16} />, onClick: () => void openInEditor('vscode') },
      { label: t('explorer.openInZed'), icon: <Icon name="external-link" size={16} />, onClick: () => void openInEditor('zed') },
    ],
    stat,
  };
}
