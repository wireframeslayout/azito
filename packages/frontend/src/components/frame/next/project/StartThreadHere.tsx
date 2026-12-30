import { useTranslation } from 'react-i18next';
import { useServerStatuses } from '../../../../hooks/useServerStatuses';
import { Button } from '../../../ui/Button';
import { Icon } from '../../../ui/Icon';
import { useOpenNewThread } from '../useOpenNewThread';

interface StartThreadHereProps {
  projectId: number;
  /** Absent with `root`: only the project is carried over. */
  serverName?: string;
  root?: string;
}

/** Opens the form of a new thread with this project and folder. */
export default function StartThreadHere({ projectId, serverName, root }: StartThreadHereProps) {
  const { t } = useTranslation('workspace');
  const openNewThread = useOpenNewThread();
  const { servers } = useServerStatuses();
  const type = servers.find((server) => server.name === serverName)?.type;
  // As `useStartFolders`: a conversation starts on the hub's own machine or an agent server.
  const unsupported = type !== undefined && type !== 'local' && type !== 'agent';
  return (
    <Button
      size="sm"
      disabled={unsupported}
      title={unsupported ? t('projectTab.startUnsupported') : undefined}
      onClick={() => openNewThread({ projectId, serverName, cwd: root })}
    >
      <Icon name="plus" size={14} />
      {t('projectTab.startHere')}
    </Button>
  );
}
