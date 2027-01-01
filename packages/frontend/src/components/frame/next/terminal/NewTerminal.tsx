import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../../../api/contractClient';
import { useAddWindowModal } from '../../../../hooks/useAddWindowModal';
import { useLoaded } from '../../../../hooks/useLoaded';
import { useServerStatuses } from '../../../../hooks/useServerStatuses';
import { useWorkspaceCatalog } from '../../../../hooks/useWorkspaceCatalog';
import { isValidTerminalRef, type ConnectPaneFn } from '../../../../lib/terminalRef';
import type { Project } from '../../../../pages/workspace/types';
import FormField from '../../../FormField';
import ResourceWarningDialog from '../../../ResourceWarningDialog';
import { threadTabScope } from '../../../threads/domIds';
import { PlaceFolder, PlaceProject } from '../../../threads/PlacePicker';
import type { PlusPickerProps } from '../../../threads/plusItems';
import { useThreadPlace, type Place } from '../../../threads/useThreadPlace';
import { Button, LoadingState, Notice } from '../../../ui';
import QuickAddWindowModal from '../../../workspace/QuickAddWindowModal';
import { panelDomId } from '../tabs/domIds';
import { focusWhenUsable } from '../tabs/focusWhenUsable';
import { terminalDataId, terminalTabData } from './terminalTabData';
import './newTerminal.css';

/** "+" → Terminal: a new window of the chosen project, in the chosen folder. */
export default function NewTerminal({ thread, open, place: where, onClose }: PlusPickerProps) {
  const { t } = useTranslation(['workspace', 'common', 'chat']);
  const [place, setPlace] = useState<Place>();
  const context = useThreadPlace({ kind: 'thread', thread }, place, setPlace);
  const { servers } = useServerStatuses();
  const catalog = useWorkspaceCatalog();
  const projectId = place?.projectId;
  const project = useLoaded<Project | null>(String(projectId), async () => (projectId === undefined
    ? { status: 200, body: null }
    : callApiWithStatus('GET /api/projects/:id', { params: { id: String(projectId) } })));
  /** The person put the dialog away: what is still under way does not take the screen. */
  const dismissed = useRef(false);

  const connect: ConnectPaneFn = (ref) => {
    if (dismissed.current || !isValidTerminalRef(ref)) return;
    const data = terminalTabData(ref, projectId);
    onClose();
    open('terminal', data, null, where);
    // Once the dialog has given the focus back, to what was opened.
    requestAnimationFrame(() => focusWhenUsable(() => {
      const panel = document.getElementById(panelDomId(threadTabScope(thread.id), terminalDataId(data)));
      return panel?.querySelector('textarea') ?? panel;
    }));
  };
  const projectServers = context.servers.map(({ serverName, workingDirectory }) => ({ serverName, workingDirectory: workingDirectory ?? undefined }));
  const add = useAddWindowModal(projectId === undefined ? undefined : String(projectId), project.data, servers, projectServers,
    () => void catalog.refresh(), undefined, connect);

  const serverName = context.server?.serverName;
  const root = place?.root;
  const chosen = project.data && serverName && context.server?.workingDirectory && root !== undefined
    && servers.some((server) => server.name === serverName)
    ? { window: `${projectId}\n${serverName}`, all: `${projectId}\n${serverName}\n${root}`, serverName, root }
    : null;
  /** What the form has been filled for: creation waits for it, so nothing is made where it was before. */
  const [filled, setFilled] = useState<{ window: string; all: string } | null>(null);
  useEffect(() => {
    if (!chosen) return;
    if (filled?.window !== chosen.window) add.openQuickAddWindow(chosen.serverName, 'terminal');
    add.setAwWorkDir(chosen.root);
    setFilled({ window: chosen.window, all: chosen.all });
    // Only when the choice changes: what the person writes in the folder field stays.
  }, [chosen?.all]);
  const ready = chosen !== null && filled?.all === chosen.all && add.awServer === chosen.serverName;

  // Also when what follows the creation failed: the window is there, and what did not happen has been said.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !add.awQuickAddOpen) onClose();
    wasOpen.current = add.awQuickAddOpen;
  }, [add.awQuickAddOpen]);

  const loading = add.addWindowLoading || add.awQuickAddLoading;
  return (
    <>
      <QuickAddWindowModal
        open
        onClose={() => {
          dismissed.current = true;
          add.closeQuickAddWindow();
          onClose();
        }}
        loading={loading}
        error={add.awError}
        submitDisabled={!ready}
        onSubmit={() => void add.handleAddWindow()}
        title={ready ? undefined : t('frame.next.terminal.title')}
        serverName={ready ? add.awServer : ''}
        agentLabel={t('common:labels.terminal')}
        showModel={false}
        workDir={add.awWorkDir}
        onWorkDirChange={add.setAwWorkDir}
        agentModel={add.awAgentModel}
        onAgentModelChange={add.setAwAgentModel}
        workerModels={add.awWorkerModels}
        muxKind={ready ? add.muxKindModel : null}
        onMuxKindChange={add.setAwMuxChoice}
        header={(
          // The place cannot change under a window that is being made.
          <div className="new-terminal" inert={add.addWindowLoading}>
            <FormField label={t('thread.project')}>
              <PlaceProject place={place} context={context} onChange={setPlace} />
            </FormField>
            {(context.project === 'failed' || project.error) && (
              <Notice tone="danger" role="alert" sub={context.error ?? project.error?.error}
                action={<Button size="sm" onClick={() => { context.retry(); project.refresh(); }}>{t('chat:retry')}</Button>}>
                {t('frame.next.terminal.projectFailed')}
              </Notice>
            )}
            {context.project === 'loading' && <LoadingState />}
            {place && context.project === 'ok' && (context.servers.some((row) => row.workingDirectory)
              ? (
                <FormField label={t('frame.next.terminal.folder')}>
                  <PlaceFolder place={place} context={context} onChange={setPlace} />
                </FormField>
              )
              : <Notice tone="warning">{t('frame.next.terminal.noServer')}</Notice>)}
          </div>
        )}
      />
      <ResourceWarningDialog
        open={add.awResourceWarning !== null}
        title={t('resourceWarning.title')}
        resources={add.awResourceWarning?.resources ?? null}
        actionLabel={t('resourceWarning.openAnyway')}
        onCancel={() => add.setAwResourceWarning(null)}
        onForce={() => add.awResourceWarning?.retry()}
      />
    </>
  );
}
