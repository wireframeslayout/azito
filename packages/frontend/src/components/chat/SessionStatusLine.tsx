import { useTranslation } from 'react-i18next';
import { Badge, MenuButton } from '../ui';
import { Icon, type IconName } from '../ui/Icon';
import type { ChatSession } from './sessionTypes';
import { folderName, useFolders } from './useStartFolders';

interface SessionStatusLineProps {
  session: ChatSession;
  /** Opens the settings from the model. Absent where they cannot be changed. */
  onOpenSettings?: () => void;
}

/**
 * Under the input: where the agent runs and how. What is shown is what the running process was started with; a saved change that
 * waits for the next start is said beside it, and where neither can be told it says so: it never claims to ask when it may not.
 */
export default function SessionStatusLine({ session, onOpenSettings }: SessionStatusLineProps) {
  const { t } = useTranslation('chat');
  const folders = useFolders(session.projectId, session.serverName);
  const branch = folders.find((folder) => folder.cwd === session.cwd)?.branch;
  const { applied } = session;
  const unknown = !applied && session.activity !== 'idle';
  const mode = applied?.permissionMode ?? session.permissionMode;
  const model = applied ? applied.model : session.model;
  const effort = applied ? applied.effort : session.effort;
  const next = (value: string) => <span className="chat-next">{t('status.fromNextStart', { value })}</span>;
  const shown = unknown ? t('status.checking') : [model ?? t('default'), effort].filter(Boolean).join(' · ');
  // `full`: what `value` is short for, told on hover and to a screen reader.
  const item = (icon: IconName, label: string, value: string, className?: string, full?: string) => (
    <div className={className} title={`${label}: ${full ?? value}`}>
      <dt className="sr-only">{label}</dt>
      <Icon name={icon} size={14} />
      {full === undefined ? <dd>{value}</dd> : <dd><span aria-hidden="true">{value}</span><span className="sr-only">{full}</span></dd>}
    </div>
  );

  const unreachable = session.activity === 'unreachable';
  /** What a narrow screen has no room for in the line. */
  const rest = [
    ...(unreachable ? [] : [`${t('server')}: ${session.serverName}`]),
    ...(branch ? [`${t('branch')}: ${branch}`] : []),
  ];

  return (
    <div className="chat-status-row">
      <dl className="chat-status" aria-label={t('status.label')}>
        {item('folder-open', t('folder'), folderName(session.cwd, folders), 'chat-status-folder', `${session.cwd}（${t('server')}: ${session.serverName}）`)}
        {unreachable
          ? <div className="chat-status-unreachable"><Icon name="warning" size={14} /><dt className="sr-only">{t('server')}</dt><dd>{t('status.unreachable', { server: session.serverName })}</dd></div>
          : item('servers', t('server'), session.serverName, 'chat-status-server')}
        {branch && item('git-commit', t('branch'), branch, 'chat-status-branch')}
        <div className="chat-status-model">
          <dt className="sr-only">{t('model')}</dt>
          <dd>
            {onOpenSettings
              ? (
                <button type="button" className="chat-status-button" onClick={onOpenSettings} aria-label={t('status.changeSettings', { value: shown })}>
                  <span>{shown}</span>
                  <Icon name="chevron-down" size={14} />
                </button>
              )
              : shown}
          </dd>
          {applied && applied.model !== session.model && next(session.model ?? t('default'))}
        </div>
        {/* Always shown: whether the agent asks before it changes anything. */}
        <div className="chat-status-permission">
          <dt className="sr-only">{t('permission.label')}</dt>
          <dd>{unknown ? t('status.checking') : <Badge tone={mode === 'bypassPermissions' ? 'orange' : 'neutral'}><span className={mode === 'bypassPermissions' ? 'chat-status-warning' : undefined}>{t(`permission.${mode}`)}</span></Badge>}</dd>
          {applied && applied.permissionMode !== session.permissionMode && next(t(`permission.${session.permissionMode}`))}
        </div>
      </dl>
      {rest.length > 0 && (
        <div className="chat-status-more">
          <MenuButton label={t('status.more')} className="chat-status-rest" items={rest.map((label) => ({ label, disabled: true, onClick: () => {} }))}>
            <Icon name="more" size={14} />
          </MenuButton>
        </div>
      )}
    </div>
  );
}
