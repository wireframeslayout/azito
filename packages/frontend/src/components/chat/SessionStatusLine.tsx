import { useTranslation } from 'react-i18next';
import { useApi } from '../../hooks/useApi';
import { Badge } from '../ui';
import type { WorktreeItem } from '../files/RootSwitcher';
import type { ChatSession } from './sessionTypes';

/** Under the input: where the agent runs and how. That it does not ask first is always said. */
export default function SessionStatusLine({ session }: { session: ChatSession }) {
  const { t } = useTranslation('chat');
  const { data } = useApi<{ worktrees?: WorktreeItem[] }>(`/servers/${encodeURIComponent(session.serverName)}/git/worktrees?project_id=${session.projectId}`);
  // The worktree the folder is in: the longest path that the folder starts with.
  const branch = (data?.worktrees ?? [])
    .filter((item) => session.cwd === item.path || session.cwd.startsWith(`${item.path}/`) || session.cwd.startsWith(`${item.path}\\`))
    .sort((a, b) => b.path.length - a.path.length)[0]?.branch;
  const unasked = session.permissionMode === 'bypassPermissions';
  return (
    <dl className="chat-status" aria-label={t('status.label')}>
      <div><dt>{t('server')}</dt><dd>{session.serverName}</dd></div>
      <div className="chat-status-folder"><dt>{t('folder')}</dt><dd title={session.cwd}>{session.cwd}</dd></div>
      {branch && <div><dt>{t('branch')}</dt><dd>{branch}</dd></div>}
      <div><dt>{t('model')}</dt><dd>{session.model ?? t('default')}</dd></div>
      <div><dt>{t('permission.label')}</dt><dd><Badge tone={unasked ? 'orange' : 'neutral'}>{t(`permission.${session.permissionMode}`)}</Badge></dd></div>
    </dl>
  );
}
