import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { projectIdOfPath } from '../../../paths';
import { useWorkspaceCatalog } from '../../../hooks/useWorkspaceCatalog';
import { useWorkspaceTargets } from '../../../hooks/useWorkspaceTargets';
import ConfirmDialog from '../../ConfirmDialog';
import { useFrame } from '../FrameProvider';
import { useReadCurrentProjectId } from '../useReturnToCurrentFrame';
import { chatRequestFromLocation, destinationFor, requestFromLocation, taskRequest, terminalRequest, terminalTargetFromLocation, tabRequestFromLocation, threadRequestFromLocation, type OpenRequest } from './openRequest';
import { useTerminalRequests, type TerminalRequest } from './terminal/useTerminalRequests';

/**
 * Takes what search, notifications and URLs ask to open. A chat and a terminal are the new screen's own, unless that
 * cannot be shown.
 */
function useOpenRequests(newScreenFailed: boolean): [OpenRequest | null, () => void] {
  const location = useLocation();
  const navigate = useNavigate();
  const { setOnOpenTask, setOnOpenInTerminal } = useWorkspaceTargets();
  const [request, setRequest] = useState<OpenRequest | null>(null);
  const urlIdRef = useRef<string>(undefined);
  urlIdRef.current = projectIdOfPath(location.pathname);
  const failedRef = useRef(newScreenFailed);
  failedRef.current = newScreenFailed;
  /** The terminal asked of the new screen that it has not taken yet; `seen`: the location has carried it. */
  const handed = useRef<{ request: TerminalRequest; seen: boolean } | null>(null);
  const notice = ({ target, projectId }: TerminalRequest) => setRequest(terminalRequest(target, projectId?.toString()));
  const terminals = useTerminalRequests((asked) => { handed.current = { request: asked, seen: false }; }, notice);

  // Kept until the new screen has taken it: one that cannot be shown after all leaves it to the current one.
  useEffect(() => {
    const pending = handed.current;
    if (!pending) return;
    const carried = tabRequestFromLocation(location.state)?.kind === 'terminal';
    pending.seen ||= carried;
    if (newScreenFailed) notice(pending.request);
    else if (pending.seen && !carried) pending.request.target.onAccepted?.();
    else return;
    handed.current = null;
  }, [location.state, newScreenFailed]);

  useEffect(() => {
    setOnOpenTask((taskId, projectId, onAccepted) => {
      terminals.drop();
      setRequest(taskRequest(taskId, projectId, onAccepted));
    });
    setOnOpenInTerminal((target) => {
      if (failedRef.current) setRequest(terminalRequest(target, urlIdRef.current));
      else terminals.open({ target, projectId: urlIdRef.current === undefined ? undefined : Number(urlIdRef.current) });
    });
    return () => {
      setOnOpenTask(null);
      setOnOpenInTerminal(null);
    };
  }, [setOnOpenTask, setOnOpenInTerminal, terminals]);

  useEffect(() => {
    const { search, state, pathname } = location;
    const urlId = urlIdRef.current;
    if (!newScreenFailed) {
      const isChat = chatRequestFromLocation(search, state, urlId) !== null;
      // What the new screen takes by itself is newer than a terminal still being looked up.
      if (isChat || threadRequestFromLocation(search, state)) terminals.drop();
      if (isChat) return;
      const target = terminalTargetFromLocation(search, state, urlId);
      if (target) {
        navigate(pathname, { replace: true, state: {} });
        terminals.open({ target, projectId: urlId === undefined ? undefined : Number(urlId), replace: true });
        return;
      }
    }
    const incoming = requestFromLocation(search, state, urlId);
    if (!incoming) return;
    terminals.drop();
    setRequest(incoming);
    navigate(pathname, { replace: true, state: {} });
  }, [newScreenFailed, location.search, location.state, location.pathname, navigate, terminals]);

  return [request, () => setRequest(null)];
}

/**
 * The new screen cannot show this yet: it says so, and offers to open it in the current one. It stands apart from
 * the new screen's own file, so that a request is kept also while that loads or when it fails.
 */
export default function OpenElsewhereNotice({ newScreenFailed }: { newScreenFailed: boolean }) {
  const { t } = useTranslation('workspace');
  const { allTasks } = useWorkspaceCatalog();
  const { switchFrame } = useFrame();
  const readCurrentProjectId = useReadCurrentProjectId();
  const [request, closeRequest] = useOpenRequests(newScreenFailed);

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
