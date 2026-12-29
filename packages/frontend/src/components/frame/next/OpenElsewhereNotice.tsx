import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { projectIdOfPath } from '../../../paths';
import { useWorkspaceCatalog } from '../../../hooks/useWorkspaceCatalog';
import { useWorkspaceTargets } from '../../../hooks/useWorkspaceTargets';
import ConfirmDialog from '../../ConfirmDialog';
import { useFrame } from '../FrameProvider';
import { useReadCurrentProjectId } from '../useReturnToCurrentFrame';
import { chatRequestFromLocation, destinationFor, requestFromLocation, taskRequest, terminalRequest, type OpenRequest } from './openRequest';

/** Takes what search, notifications and URLs ask to open. A chat is the new screen's own, unless that cannot be shown. */
function useOpenRequests(takesChat: boolean): [OpenRequest | null, () => void] {
  const location = useLocation();
  const navigate = useNavigate();
  const { setOnOpenTask, setOnOpenInTerminal } = useWorkspaceTargets();
  const [request, setRequest] = useState<OpenRequest | null>(null);
  const urlIdRef = useRef<string>(undefined);
  urlIdRef.current = projectIdOfPath(location.pathname);

  useEffect(() => {
    setOnOpenTask((taskId, projectId, onAccepted) => setRequest(taskRequest(taskId, projectId, onAccepted)));
    setOnOpenInTerminal((req) => setRequest(terminalRequest(req, urlIdRef.current)));
    return () => {
      setOnOpenTask(null);
      setOnOpenInTerminal(null);
    };
  }, [setOnOpenTask, setOnOpenInTerminal]);

  useEffect(() => {
    if (!takesChat && chatRequestFromLocation(location.search, location.state, urlIdRef.current)) return;
    const incoming = requestFromLocation(location.search, location.state, urlIdRef.current);
    if (!incoming) return;
    setRequest(incoming);
    navigate(location.pathname, { replace: true, state: {} });
  }, [takesChat, location.search, location.state, location.pathname, navigate]);

  return [request, () => setRequest(null)];
}

/**
 * The new screen cannot show this yet: it says so, and offers to open it in the current one. It stands apart from
 * the new screen's own file, so that a request is kept also while that loads or when it fails.
 */
export default function OpenElsewhereNotice({ takesChat }: { takesChat: boolean }) {
  const { t } = useTranslation('workspace');
  const { allTasks } = useWorkspaceCatalog();
  const { switchFrame } = useFrame();
  const readCurrentProjectId = useReadCurrentProjectId();
  const [request, closeRequest] = useOpenRequests(takesChat);

  const openInCurrent = () => {
    if (!request) return;
    const owner = request.projectId
      ?? allTasks.find((task) => task.id === request.taskId)?.projectId
      ?? readCurrentProjectId();
    void switchFrame('current', destinationFor(request, owner)).then((switched) => {
      if (switched) request.onAccepted?.();
    });
  };

  return (
    <ConfirmDialog
      open={request !== null}
      title={t('frame.openElsewhere.title')}
      message={t('frame.openElsewhere.message')}
      confirmLabel={t('frame.openElsewhere.open')}
      confirmVariant="primary"
      onConfirm={openInCurrent}
      onCancel={closeRequest}
    />
  );
}
