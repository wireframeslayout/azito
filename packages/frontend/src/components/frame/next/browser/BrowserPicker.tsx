import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../../../api/contractClient';
import { useBrowserGroups } from '../../../../hooks/useBrowserGroups';
import { useHeldStill } from '../../../../hooks/useHeldStill';
import { useKeptPlaces } from '../../../../hooks/useKeptPlaces';
import { pressValue, usePressGuard } from '../../../../hooks/usePressGuard';
import { useServerStatuses } from '../../../../hooks/useServerStatuses';
import { browserTabKey, isAgentBrowserGroup, newBrowserGroupId } from '../../../../lib/browserGroup';
import { isBrowserCapable } from '../../../../lib/browserServers';
import Modal from '../../../Modal';
import { threadTabScope } from '../../../threads/domIds';
import type { PlusPickerProps } from '../../../threads/plusItems';
import { threadProjects } from '../../../threads/threadProjects';
import { Button, Chip, EmptyState, LoadingState, Notice } from '../../../ui';
import { Icon } from '../../../ui/Icon';
import { ListRow, ListRowGroup } from '../../../ui/ListRow';
import { panelDomId } from '../tabs/domIds';
import { focusWhenUsable } from '../tabs/focusWhenUsable';
import '../tabs/nextTabs.css';

/** Loading that is over sooner than this shows nothing: with one server the browser opens without a dialog. */
const SLOW_MS = 400;

function PickerDialog({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const { t } = useTranslation('workspace');
  return <Modal title={t('frame.next.browser.picker.title')} open onClose={onClose} maxWidth={440}>{children}</Modal>;
}

function Failed({ reason, onRetry }: { reason: string; onRetry: () => void }) {
  const { t } = useTranslation(['workspace', 'chat']);
  return (
    <Notice tone="danger" role="alert" sub={reason} action={<Button size="sm" onClick={onRetry}>{t('chat:retry')}</Button>}>
      {t('frame.next.browser.picker.failed')}
    </Notice>
  );
}

/** The names of the servers of the projects, each once; asked again by `retry`. */
function useProjectServerNames(projectIds: number[]) {
  const [answer, setAnswer] = useState<{ names?: string[]; error?: string }>({});
  const [attempt, setAttempt] = useState(0);
  const ids = projectIds.join();

  useEffect(() => {
    let stale = false;
    setAnswer({});
    void Promise.all((ids ? ids.split(',') : []).map(async (id) => {
      const { status, body } = await callApiWithStatus('GET /api/projects/:id/servers', { params: { id } });
      if (status !== 200 || !Array.isArray(body)) throw new Error(`HTTP ${status}`);
      return body.map((entry) => entry.serverName);
    })).then(
      (names) => { if (!stale) setAnswer({ names: [...new Set(names.flat())] }); },
      (error: unknown) => { if (!stale) setAnswer({ error: error instanceof Error ? error.message : String(error) }); },
    );
    return () => { stale = true; };
  }, [ids, attempt]);

  return { ...answer, retry: useCallback(() => setAttempt((n) => n + 1), []) };
}

interface Row {
  key: string;
  gone: boolean;
  serverName: string;
  /** Null: a new browser. */
  group: { groupId: string; url: string | null; pageCount: number } | null;
}

interface ChoicesProps extends PlusPickerProps {
  usable: string[];
  unusable: string[];
  isSlow: boolean;
  /** `made`: the browser is a new one, opened by this. */
  choose: (serverName: string, groupId: string, made: boolean) => void;
}

/** Which browser of which server. With one server that has none open, there is nothing to choose. */
function Choices({ usable, unusable, isSlow, choose, onClose, thread }: ChoicesProps) {
  const { t } = useTranslation('workspace');
  const { groups, errors, refresh, loaded } = useBrowserGroups(usable);
  const { still, handlers: hold } = useHeldStill();
  const rows = useKeptPlaces<Row, { id: string; rows: Row[] }>(usable.map((serverName) => ({
    id: serverName,
    rows: [
      { key: serverName, gone: false, serverName, group: null },
      ...(groups[serverName] ?? []).map((group): Row => ({
        key: browserTabKey(serverName, group.groupId),
        gone: false,
        serverName,
        group: { groupId: group.groupId, url: group.urls.find((url) => url !== null) ?? null, pageCount: group.pageCount },
      })),
    ],
  })), still, String(thread.id));

  const openNew = (serverName: string) => choose(serverName, newBrowserGroupId(), true);
  const pick = ({ serverName, group }: Row) => {
    if (group) choose(serverName, group.groupId, false);
    else openNew(serverName);
  };
  // A row that grows the list moves the whole dialog under the finger: what was pressed is still what is meant.
  const guard = usePressGuard((_, pressedKey) => {
    const pressed = rows.flatMap((server) => server.rows).find((candidate) => candidate.key === pressedKey && !candidate.gone);
    if (pressed) pick(pressed);
  });

  // Decided by the first list only: one read again while the dialog is up must not open a browser nobody asked for.
  const directly = useRef<boolean | null>(null);
  if (loaded) directly.current ??= usable.length === 1 && !groups[usable[0]] && !errors[usable[0]];
  const direct = directly.current === true;
  const opened = useRef(false);
  useEffect(() => {
    if (!direct || opened.current) return;
    opened.current = true;
    openNew(usable[0]);
  });

  if (!loaded) return isSlow ? <PickerDialog onClose={onClose}><LoadingState /></PickerDialog> : null;
  if (direct) return null;

  const row = (entry: Row) => {
    const { key, gone, group } = entry;
    return (
      <ListRow
        key={key}
        size="sm"
        icon={<Icon name={group ? 'browser' : 'plus'} size={14} />}
        title={group ? group.url ?? t('frame.next.browser.picker.blank') : t('frame.next.browser.picker.newPage')}
        description={gone
          ? t('frame.next.browser.picker.gone')
          : group && t('frame.next.browser.picker.pages', { count: group.pageCount })}
        chips={group && isAgentBrowserGroup(group.groupId) && <Chip>{t('frame.next.browser.picker.agent')}</Chip>}
        disabled={gone}
        buttonProps={{ 'data-press': pressValue('open', key) }}
        onClick={() => pick(entry)}
      />
    );
  };

  return (
    <PickerDialog onClose={onClose}>
      {usable.length + unusable.length === 0 && <EmptyState title={t('frame.next.browser.picker.noServers')} />}
      <div className="next-browser-picker" {...hold} {...guard.handlers}>
        {rows.map((server) => (
          <section key={server.id} aria-label={server.id}>
            <h3>{server.id}</h3>
            {errors[server.id] && <Failed reason={errors[server.id]} onRetry={refresh} />}
            <ListRowGroup>{server.rows.map(row)}</ListRowGroup>
          </section>
        ))}
        {unusable.map((name) => (
          <section key={name} aria-label={name}>
            <h3>{name}</h3>
            <ListRowGroup>
              <ListRow size="sm" icon={<Icon name="browser" size={14} />} title={t('frame.next.browser.picker.newPage')}
                description={<span className="next-browser-picker-reason">{t('frame.next.browser.picker.unsupported')}</span>}
                disabled onClick={() => {}} />
            </ListRowGroup>
          </section>
        ))}
      </div>
    </PickerDialog>
  );
}

/** "+" → Browser: a browser on a server of the thread's project (of the projects it works in, for a thread across them). */
export default function BrowserPicker(props: PlusPickerProps) {
  const { thread, open, place, onClose } = props;
  const { t } = useTranslation('workspace');
  const { servers, serversLoaded, serversError, refresh } = useServerStatuses();
  const projectIds = thread.projectId !== null ? [thread.projectId] : threadProjects(thread);
  const project = useProjectServerNames(projectIds);
  const [isSlow, setIsSlow] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setIsSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, []);

  if (projectIds.length === 0) {
    return <PickerDialog onClose={onClose}><EmptyState title={t('frame.next.browser.picker.noProject')} /></PickerDialog>;
  }
  const failure = project.error ?? (serversLoaded ? null : serversError);
  if (failure) {
    const retry = () => {
      project.retry();
      // A failure of this is kept in `serversError`, which is shown.
      refresh().catch(() => {});
    };
    return <PickerDialog onClose={onClose}><Failed reason={failure} onRetry={retry} /></PickerDialog>;
  }
  if (!project.names || !serversLoaded) return isSlow ? <PickerDialog onClose={onClose}><LoadingState /></PickerDialog> : null;

  const inProject = servers.filter((server) => project.names!.includes(server.name));
  const choose = (serverName: string, groupId: string, made: boolean) => {
    onClose();
    open('browser', made ? { serverName, groupId, made } : { serverName, groupId }, null, place);
    // Once the dialog has given the focus back, to what was opened.
    requestAnimationFrame(() => focusWhenUsable(() => document.getElementById(panelDomId(threadTabScope(thread.id), browserTabKey(serverName, groupId)))));
  };

  return (
    <Choices
      {...props}
      usable={inProject.filter(isBrowserCapable).map((server) => server.name)}
      unusable={inProject.filter((server) => !isBrowserCapable(server)).map((server) => server.name)}
      isSlow={isSlow}
      choose={choose}
    />
  );
}
