import { useTranslation } from 'react-i18next';
import { Badge } from '../ui';
import type { ChatSession } from './sessionTypes';
import { folderName, useFolders } from './useStartFolders';

/**
 * Under the input: where the agent runs and how. What is shown is what the running process was started with; a saved change that
 * waits for the next start is said beside it, and where neither can be told it says so: it never claims to ask when it may not.
 */
export default function SessionStatusLine({ session }: { session: ChatSession }) {
  const { t } = useTranslation('chat');
  const folders = useFolders(session.projectId, session.serverName);
  const branch = folders.find((folder) => folder.cwd === session.cwd)?.branch;
  const { applied } = session;
  const unknown = !applied && session.activity !== 'idle';
  const mode = applied?.permissionMode ?? session.permissionMode;
  const model = applied ? applied.model : session.model;
  const next = (value: string) => <span className="chat-next">{t('status.fromNextStart', { value })}</span>;

  return (
    <dl className="chat-status" aria-label={t('status.label')}>
      <div><dt>{t('server')}</dt><dd>{session.serverName}</dd></div>
      <div className="chat-status-folder"><dt>{t('folder')}</dt><dd title={session.cwd}>{folderName(session.cwd, folders)}</dd></div>
      {branch && <div><dt>{t('branch')}</dt><dd>{branch}</dd></div>}
      <div>
        <dt>{t('model')}</dt>
        <dd>{unknown ? t('status.checking') : model ?? t('default')}</dd>
        {applied && applied.model !== session.model && next(session.model ?? t('default'))}
      </div>
      <div>
        <dt>{t('permission.label')}</dt>
        <dd>{unknown ? t('status.checking') : <Badge tone={mode === 'bypassPermissions' ? 'orange' : 'neutral'}>{t(`permission.${mode}`)}</Badge>}</dd>
        {applied && applied.permissionMode !== session.permissionMode && next(t(`permission.${session.permissionMode}`))}
      </div>
    </dl>
  );
}
