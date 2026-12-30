import type { RouteBody } from '@azito/contract';
import { useState, useCallback, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { api, apiWithStatus } from '../api/client';
import { callApiAt, callApiWithStatusAt } from '../api/contractClient';
import { failureOf } from '../lib/failureReason';
import { outcomeOf } from '../lib/requestOutcome';
import type { MuxDriverKind } from '@azito/shared';
import type { Project, Server, Session } from '../pages/workspace/types';
import type { ResourceStatus } from '../components/ResourceWarningDialog';
import { resolveWindowRegistrationRef, registeredWindowTerminalRef, taskWindowRegistration, type TerminalRef } from '../lib/terminalRef';
import { useAgentDefinitions, type AgentDefinition } from './useAgentDefinitions';
import { useConfirm } from './useConfirm';
import { useServerStatuses } from './useServerStatuses';
import { fetchSessionsForServers } from '../lib/fetchServerSessions';
import { findSessionByKey, sessionKindOf, windowTargetSelectOptions } from '../lib/sessionKind';
import { muxCreateFailureText, muxKindSelectModel } from '../lib/muxKindChoice';
import { useMisaoInstallOffer } from './useMisaoInstallOffer';
import { useMuxKindAvailability } from './useMuxKindAvailability';
import type { TaskWindowAttachment, TaskWindowExtra } from '../lib/taskWindowAttach';

/** 409 insufficient_resources レスポンス（api() はステータスを返さないため body のマーカーで判定する） */
export function isInsufficientResources(res: unknown): res is { error: string; resources: ResourceStatus } {
  return typeof res === 'object' && res !== null
    && (res as Record<string, unknown>)['error'] === 'insufficient_resources';
}

/** 409 window_exists レスポンス */
export function isWindowExists(res: unknown): res is { error: string; windowName: string } {
  return typeof res === 'object' && res !== null
    && (res as Record<string, unknown>)['error'] === 'window_exists';
}

/** The 201 body of `POST /mux/workspaces[/:ws/windows]`. */
interface MuxCreateResponse { ok: boolean; ref: string; target: string; windowName: string; agentSessionId?: string | null }

export type AgentPreset = { command: string; label: string };

/** 起動コマンド選択肢（シェルのみ / 起動可能な各エージェント / カスタム）。ウィンドウ追加とペイン追加で共通。 */
export function buildAgentPresets(agentDefs: AgentDefinition[], t: TFunction<'workspace'>): Record<string, AgentPreset> {
  const map: Record<string, AgentPreset> = {
    none: { command: '', label: t('addWindow.noneShellOnly') },
  };
  for (const def of agentDefs) {
    if (def.launchable) {
      map[def.type] = { command: def.launchCommand ?? '', label: def.label };
    }
  }
  map.custom = { command: '', label: t('addWindow.customCommand') };
  return map;
}

/**
 * agent の起動コマンドを組み立てる。`baseCommand` はサーバー(AgentRegistry)由来の
 * モデル/追加引数なし起動コマンド。'none' / 'custom' はエージェント種別ではなく
 * UI 専用の仮想選択肢なので、ここでのみ特別扱いする。
 */
/**
 * 新しいウィンドウの作成 API に渡す `launch`。ワーカーをプログラムとして起動するホスト（Windows）は、エージェントをその窓の最初のペインとして
 * 1 回の作成で起動する（シェルのペインを作ってから launch-agent で置き換えない）。それ以外は undefined で、窓を作ってからシェルに打ち込む。
 */
export function buildNewWindowLaunch(
  hostPlatform: string | undefined,
  agent: string,
  agentCommand: string,
  workDir: string,
): { command: string; workerType: string; workingDirectory?: string } | undefined {
  if (hostPlatform !== 'win32' || agent === 'none' || !agentCommand) return undefined;
  return { command: agentCommand, workerType: agent === 'custom' ? 'generic' : agent, ...(workDir.trim() ? { workingDirectory: workDir.trim() } : {}) };
}

export function buildAgentCommand(
  agent: string,
  model: string,
  baseCommand: string,
  customCommand?: string,
): string {
  if (agent === 'none') return '';
  if (agent === 'custom') return (customCommand || '').trim();
  let cmd = baseCommand;
  if (model) cmd += ` --model '${model.replace(/'/g, "'\\''")}'`;
  return cmd;
}

export type QuickAddAgent = 'claude' | 'codex' | 'terminal';

export function useAddWindowModal(
  projectId: string | undefined,
  project: Project | null,
  servers: Server[],
  projectServers: { serverName: string; workingDirectory?: string }[],
  refreshWorkspace: () => void,
  refreshSessions?: () => Promise<void>,
  onConnect?: (refOrServerName: TerminalRef | string, targetOrProjectId?: string | number, projectId?: number) => void,
  onTaskWindowAdded?: (taskId: number, serverName: string, tmuxTarget: string, label: string, activate: boolean, extra?: TaskWindowExtra) => Promise<TaskWindowAttachment>,
) {
  const [addWindowOpen, setAddWindowOpen] = useState(false);
  const [awMode, setAwModeState] = useState<'existing' | 'session' | 'new'>('existing');
  const [awServer, setAwServerState] = useState('');
  // The mux the user picked for a new window; null until they pick (the server's default applies).
  const [awMuxChoice, setAwMuxChoice] = useState<MuxDriverKind | null>(null);
  const [awTarget, setAwTarget] = useState('');
  const [awLabel, setAwLabel] = useState('');
  const [awSessionData, setAwSessionData] = useState<Record<string, Session[]>>({});
  const [awOfflineServers, setAwOfflineServers] = useState<string[]>([]);
  const [awSelectedSession, setAwSelectedSession] = useState('');
  const [awNewSession, setAwNewSession] = useState('');
  const [awNewWindowName, setAwNewWindowName] = useState('');
  const [awNewCommand, setAwNewCommand] = useState('');
  const [awWorkDir, setAwWorkDir] = useState('');
  const [awAgent, setAwAgent] = useState('none');
  const [awAgentModel, setAwAgentModel] = useState('');
  const [awWorkerModels, setAwWorkerModels] = useState<{ id: string; label: string }[]>([]);
  const [addWindowLoading, setAddWindowLoading] = useState(false);
  const [awTaskId, setAwTaskId] = useState<number | null>(null);
  /** Why the last try made no window; told in the dialog, which stays open. */
  const [awError, setAwError] = useState<string | null>(null);
  const [awEffectiveProjectId, setAwEffectiveProjectId] = useState<string | undefined>(undefined);
  const [awEffectiveProjectServers, setAwEffectiveProjectServers] = useState<{ serverName: string; workingDirectory?: string }[] | undefined>(undefined);
  const [awEffectiveProject, setAwEffectiveProject] = useState<Project | undefined>(undefined);
  const [awResourceWarning, setAwResourceWarning] = useState<{ resources: ResourceStatus; retry: () => void } | null>(null);
  const [awQuickAddOpen, setAwQuickAddOpen] = useState(false);
  const [awQuickAddAgent, setAwQuickAddAgent] = useState<QuickAddAgent>('terminal');
  const [awQuickAddLoading, setAwQuickAddLoading] = useState(false);
  // クイック追加の呼び出し世代。連打時、後発の呼び出しだけが自分の取得結果を state に反映できるようにする。
  const awQuickAddGenRef = useRef(0);

  const { t } = useTranslation('workspace');
  const { agents: agentDefs, loading: agentDefsLoading, error: agentDefsError } = useAgentDefinitions('worker');
  const confirm = useConfirm();
  const withMisaoInstall = useMisaoInstallOffer();
  const { statuses } = useServerStatuses();
  const isServerOffline = useCallback((name: string) => statuses[name]?.status === 'offline', [statuses]);

  const awServerInfo = servers.find((s) => s.name === awServer);
  const muxAvailability = useMuxKindAvailability(awServerInfo, addWindowOpen || awQuickAddOpen);
  const muxKindModel = awServerInfo ? muxKindSelectModel(awServerInfo, muxAvailability, awMuxChoice) : null;

  /** Switching the server drops the mux pick: it was made against the previous server's availability. */
  const setAwServer = useCallback((name: string) => {
    setAwServerState(name);
    setAwMuxChoice(null);
    setAwError(null);
  }, []);
  const setAwMode = useCallback((mode: 'existing' | 'session' | 'new') => {
    setAwModeState(mode);
    setAwError(null);
  }, []);

  const agentPresets = useMemo(() => buildAgentPresets(agentDefs, t), [agentDefs, t]);

  const handleAgentChange = useCallback(async (agent: string) => {
    setAwAgent(agent);
    setAwAgentModel('');
    if (agent === 'none' || agent === 'custom') {
      setAwWorkerModels([]);
      return;
    }
    try {
      const models = await callApiAt('GET /api/workers/models/:type', `/workers/models/${agent}`);
      setAwWorkerModels(Array.isArray(models) ? models : []);
    } catch {
      setAwWorkerModels([]);
    }
  }, []);

  const openAddWindow = useCallback(async (
    forTask: boolean = false,
    overrideProject?: { projectId: string; project: Project; projectServers: { serverName: string; workingDirectory?: string }[] },
    taskId?: number,
  ) => {
    // クイック追加の走行中に汎用モーダルを開いた場合、先発のクイック追加取得が後から届いて
    // 汎用モーダルの awSessionData/awWorkerModels を上書きしないよう、世代を進めて無効化する。
    awQuickAddGenRef.current++;
    const effectiveProjectServers = overrideProject?.projectServers ?? projectServers;
    const effectiveProject = overrideProject?.project ?? project;
    setAwEffectiveProjectId(overrideProject?.projectId);
    setAwEffectiveProjectServers(overrideProject?.projectServers);
    setAwEffectiveProject(overrideProject?.project ?? undefined);
    const availableServers = effectiveProjectServers.length > 0
      ? servers.filter((s) => effectiveProjectServers.some((ps) => ps.serverName === s.name))
      : servers;
    const { data, offline } = await fetchSessionsForServers(availableServers, isServerOffline);
    setAwSessionData(data);
    setAwOfflineServers(offline);
    const firstServer = availableServers[0]?.name || '';
    setAwServer(firstServer);
    setAwTarget(''); setAwLabel(''); setAwMode('new');
    setAwSelectedSession('');
    const ps = effectiveProjectServers.find((p) => p.serverName === firstServer);
    setAwNewSession(effectiveProject?.slug || '');
    setAwNewWindowName(''); setAwNewCommand('');
    setAwWorkDir(ps?.workingDirectory || effectiveProject?.workingDirectory || '');
    setAwAgent('none'); setAwAgentModel(''); setAwWorkerModels([]);
    setAwTaskId(taskId ?? null);
    setAddWindowOpen(true);
  }, [servers, projectServers, project, isServerOffline, setAwServer]);

  /**
   * ServerGroup のクイック追加アイコン（claude/codex/terminal）用。サーバー・エージェント種別は
   * 呼び出し時点で確定しているため、モデル選択と作業ディレクトリだけを入力させる最小限のモーダルを開く。
   * 送信は handleAddWindow の 'new' モードをそのまま使う（同じ API・同じパラメータ組み立て）。
   */
  const openQuickAddWindow = useCallback((serverName: string, agentType: QuickAddAgent) => {
    // 世代を確定させてからモーダルを同期的に開く。連打された場合、非同期取得が届いた時点で
    // 自分がまだ最新世代かを確認し、そうでなければ結果を破棄する（先発の遅い応答が後発を上書きしない）。
    const gen = ++awQuickAddGenRef.current;
    setAwServer(serverName);
    setAwTarget(''); setAwLabel(''); setAwMode('new');
    setAwSelectedSession('');
    const ps = projectServers.find((p) => p.serverName === serverName);
    setAwNewSession(project?.slug || '');
    setAwNewWindowName(''); setAwNewCommand('');
    setAwWorkDir(ps?.workingDirectory || project?.workingDirectory || '');
    setAwTaskId(null);
    setAwEffectiveProjectId(undefined);
    setAwEffectiveProjectServers(undefined);
    setAwEffectiveProject(undefined);
    setAwQuickAddAgent(agentType);
    const agent = agentType === 'terminal' ? 'none' : agentType;
    setAwAgent(agent);
    setAwAgentModel('');
    setAwWorkerModels([]);
    setAwSessionData({});
    setAwOfflineServers([]);
    setAwQuickAddOpen(true);
    setAwQuickAddLoading(true);

    void (async () => {
      const { data, offline } = await fetchSessionsForServers([{ name: serverName }], isServerOffline);
      let models: { id: string; label: string }[] = [];
      if (agent !== 'none') {
        try {
          const m = await callApiAt('GET /api/workers/models/:type', `/workers/models/${agent}`);
          if (Array.isArray(m)) models = m;
        } catch {}
      }
      if (awQuickAddGenRef.current !== gen) return; // 自分より後の呼び出しがある場合は破棄
      setAwSessionData(data);
      setAwOfflineServers(offline);
      setAwWorkerModels(models);
      setAwQuickAddLoading(false);
    })();
  }, [projectServers, project, isServerOffline, setAwServer]);

  /**
   * クイック追加モーダルを閉じる。世代を進めて、走行中の取得（openQuickAddWindow 内の
   * 非同期処理）が後から届いても awSessionData/awWorkerModels を上書きしないようにする。
   */
  const closeQuickAddWindow = useCallback(() => {
    awQuickAddGenRef.current++;
    setAwQuickAddOpen(false);
  }, []);

  /** 既存ウィンドウ/セッション取り込みモードへ切り替える前に、未取得でオフラインでもないサーバーのセッションを並列取得する。 */
  const loadMissingSessions = useCallback(async (): Promise<void> => {
    const missing = servers.filter((s) => !awSessionData[s.name] && !awOfflineServers.includes(s.name));
    if (missing.length === 0) return;
    const { data, offline } = await fetchSessionsForServers(missing, isServerOffline);
    setAwSessionData((prev) => ({ ...prev, ...data }));
    setAwOfflineServers((prev) => [...new Set([...prev, ...offline])]);
  }, [servers, awSessionData, awOfflineServers, isServerOffline]);

  const getWindowTargets = useCallback((): { value: string; label: string }[] =>
    windowTargetSelectOptions(awSessionData[awServer] || []), [awSessionData, awServer]);

  /** What did and did not happen, in a dialog that stays until it is read (a toast would be gone before that). */
  const reportIncomplete = useCallback((sentences: string[]) => {
    void confirm({ title: t('addWindow.incompleteTitle'), message: sentences.join(' '), confirmLabel: t('common:actions.close') });
  }, [confirm, t]);

  /** Why a window is not attached to its task, as a sentence. */
  const attachFailure = useCallback((reason: string): string => (reason === 'ref required for this server'
    ? t('toast.taskWindowRefRequired')
    : t('addWindow.attachFailed', { error: reason })), [t]);

  // launch-agent の再送（force 付き）。ウィンドウ作成後に 409 になったケースの retry 用。
  const launchAgent = useCallback(async function launch(windowId: number, command: string, force: boolean, where: { name: string; server: string }): Promise<void> {
    const outcome = await outcomeOf((callApiWithStatusAt('POST /api/windows/:id/launch-agent', `/windows/${windowId}/launch-agent`, { body: { command, force } }) as Promise<unknown> as Promise<{ status: number; body: Record<string, unknown> }>));
    if (outcome.kind === 'refused' && isInsufficientResources(outcome.body)) {
      setAwResourceWarning({
        resources: outcome.body.resources,
        retry: () => {
          setAwResourceWarning(null);
          void launch(windowId, command, true, where);
        },
      });
      return;
    }
    if (outcome.kind === 'ok') return;
    reportIncomplete([
      t('addWindow.created', where),
      t('addWindow.registered'),
      t(outcome.kind === 'refused' ? 'addWindow.launchRefused' : 'addWindow.launchUnknown', { error: outcome.reason }),
      t('addWindow.nextTerminal'),
    ]);
  }, [reportIncomplete, t]);

  /** The steps after the mux has made the window, in order. A step that fails is reported; it never throws for one. */
  const finishNewWindow = useCallback(async (
    createdWindow: MuxCreateResponse,
    { sessionName, newKind, newWindowLaunch, agentCmd, force, effectiveProjectId, numericProjectId }: {
      sessionName: string; newKind: MuxDriverKind; newWindowLaunch: ReturnType<typeof buildNewWindowLaunch>;
      agentCmd: string; force: boolean; effectiveProjectId: string | undefined; numericProjectId: number | undefined;
    },
  ): Promise<void> => {
    const where = { name: `${sessionName}:${createdWindow.windowName}`, server: awServer };
    const createdTarget = createdWindow.target;
    const createdRef: string = createdWindow.ref;

    const target = createdTarget;
    const label = awLabel.trim() || awNewWindowName.trim() || '';
    const newRef = createdRef;
    // tmux keeps its target on the registered row; a misao window is identified by its ref alone.
    const windowBody: Record<string, unknown> = { server_name: awServer, ...(newKind === 'tmux' ? { tmux_target: target } : {}), ref: newRef, label, ...(createdWindow.agentSessionId ? { agent_session_id: createdWindow.agentSessionId } : {}) };
    if (awAgent !== 'none') {
      windowBody['window_type'] = 'agent';
      windowBody['worker_type'] = awAgent === 'custom' ? 'generic' : awAgent;
      windowBody['worker_model'] = awAgentModel || undefined;
    }
    // Also without an agent: making the window again starts it there.
    windowBody['working_directory'] = awWorkDir.trim() || undefined;
    const registration = await outcomeOf(callApiWithStatusAt('POST /api/projects/:id/windows', `/projects/${effectiveProjectId}/windows`, { body: windowBody as RouteBody<'POST /api/projects/:id/windows'> }) as Promise<unknown> as Promise<{ status: number; body: { ok: boolean; id: number } }>);
    if (registration.kind !== 'ok') {
      // Every later step addresses the registered window, so none of them runs.
      const refused = registration.kind === 'refused';
      reportIncomplete([
        t('addWindow.created', where),
        t(refused ? 'addWindow.registerRefused' : 'addWindow.registerUnknown', { error: registration.reason }),
        ...(!newWindowLaunch && agentCmd ? [t('addWindow.skippedAgent')] : []),
        t(refused ? 'addWindow.nextImport' : 'addWindow.nextImportIfMissing'),
      ]);
      return;
    }
    const created = registration.body;
    const extra = awAgent !== 'none'
      ? { windowType: 'agent' as const, workerType: awAgent === 'custom' ? 'generic' : awAgent, workerModel: awAgentModel || undefined, workingDirectory: awWorkDir.trim() || undefined }
      : undefined;
    const startAgent = async (): Promise<void> => {
      // ウィンドウ作成後の launch-agent が 409 になった場合はウィンドウ自体は残し、
      // retry では launch-agent のみ force 再送する（ウィンドウを二重作成しない）
      if (!newWindowLaunch && agentCmd) await launchAgent(created.id, agentCmd, force, where);
    };
    if (awTaskId != null) {
      // Attached first: the hub starts an agent of a task's window under that task's rules (what is blocked for it).
      if (!onTaskWindowAdded) throw new Error('A task window cannot be added without onTaskWindowAdded');
      const attached = await onTaskWindowAdded(awTaskId, awServer, target, label, true, { ...extra, ref: newRef });
      if (!attached.ok) {
        // Not started: it would run without what is blocked for the task's windows. A program the window was made with is running already.
        reportIncomplete([
          t('addWindow.created', where),
          t('addWindow.registered'),
          attachFailure(attached.reason),
          ...(agentCmd ? [t(newWindowLaunch ? 'addWindow.agentRunningUnattached' : 'addWindow.skippedAgent')] : []),
          t('addWindow.nextTerminal'),
        ]);
        return;
      }
      await startAgent();
    } else {
      // Started before the terminal is opened: what the person types there does not run into the agent's line.
      await startAgent();
      const termRef: TerminalRef = { kind: 'windowId', serverName: awServer, windowId: created.id, pane: 1 };
      onConnect?.(termRef, numericProjectId);
    }
  }, [awServer, awLabel, awNewWindowName, awAgent, awAgentModel, awWorkDir, awTaskId, onTaskWindowAdded, onConnect, launchAgent, reportIncomplete, attachFailure, t]);

  const handleAddWindow = useCallback(async function perform(force = false) {
    if (addWindowLoading) return;
    if (awMode === 'existing') {
      if (!awTarget) return setAwError(t('addWindow.selectWindowError'));
    } else if (awMode === 'session') {
      if (!awSelectedSession) return setAwError(t('addWindow.selectSessionError'));
    } else {
      if (!awNewSession.trim()) return setAwError(t('addWindow.sessionNameRequired'));
    }
    setAddWindowLoading(true);
    setAwError(null);
    const effectiveProjectId = awEffectiveProjectId || projectId;
    const numericProjectId = effectiveProjectId ? parseInt(effectiveProjectId, 10) : undefined;
    // A new session/window is created in the mux the user picked (the server's default unless changed); an existing one is registered in its own mux.
    const newKind: MuxDriverKind = muxKindModel?.value ?? 'tmux';
    // The window is already registered on the project when the task attachment fails; surface it instead of rejecting.
    const failTaskWindow = (err: unknown): void => {
      console.error('task window add failed', err);
      setAwError(t('addWindow.taskWindowAddFailed'));
    };
    try {
      if (awMode === 'session') {
        const sess = findSessionByKey(awSessionData[awServer] || [], awSelectedSession);
        if (!sess) throw new Error(`session ${awSelectedSession} is not listed on ${awServer}`);
        const sessionKind = sessionKindOf(sess);
        const refused = await failureOf(callApiAt('POST /api/projects/:id/windows/session', `/projects/${effectiveProjectId}/windows/session`, { body: { server_name: awServer, session: sess.name, kind: sessionKind } }));
        if (refused) return setAwError(t('addWindow.addFailed', { error: refused }));
        if (sess.windows.length > 0) {
          if (awTaskId != null) {
            let notAttached: string | null = null;
            try {
              for (const [index, w] of sess.windows.entries()) {
                const reg = taskWindowRegistration({ muxKind: sessionKind, target: `${sess.name}:${w.name}`, ref: w.ref });
                if (!reg) throw new Error(`window ref is not resolved for ${sess.name}:${w.name}`);
                const attached = await onTaskWindowAdded?.(awTaskId, awServer, reg.target, w.name, index === 0, reg.ref ? { ref: reg.ref } : undefined);
                if (attached && !attached.ok) notAttached ??= attachFailure(attached.reason);
              }
            } catch (err) {
              failTaskWindow(err);
              return;
            }
            if (notAttached !== null) return setAwError(notAttached);
          } else {
            const firstWin = sess.windows[0];
            const firstPane = firstWin.panes[0];
            if (firstPane) {
              // The server-reported windowId / ref identifies the window for every mux kind; no tmux ref is synthesised from the target.
              const termRef: TerminalRef = firstWin.windowId !== null
                ? { kind: 'windowId', serverName: awServer, windowId: firstWin.windowId, pane: firstPane.ordinal }
                : { kind: 'ref', serverName: awServer, ref: firstWin.ref, pane: firstPane.ordinal };
              onConnect?.(termRef, numericProjectId);
            }
          }
        }
      } else if (awMode === 'existing') {
        const option = windowTargetSelectOptions(awSessionData[awServer] || []).find((o) => o.value === awTarget);
        if (!option) throw new Error(`window ${awTarget} is not listed on ${awServer}`);
        const muxKind = option.kind;
        // tmux keeps its target-derived ref; another mux uses the ref the server reported for the picked window.
        const existingRef = muxKind === 'tmux'
          ? resolveWindowRegistrationRef({ muxKind, target: awTarget, sessions: awSessionData[awServer] })
          : option.ref;
        if (!existingRef) throw new Error(`window ref is not resolved for ${awTarget}`);
        const registered = await callApiAt('POST /api/projects/:id/windows', `/projects/${effectiveProjectId}/windows`, { body: { server_name: awServer, tmux_target: awTarget, ref: existingRef, label: awLabel.trim() } });
        const refused = await failureOf(Promise.resolve(registered));
        if (refused) return setAwError(t('addWindow.addFailed', { error: refused }));
        if (awTaskId != null) {
          try {
            const reg = taskWindowRegistration({ muxKind, target: awTarget, ref: existingRef });
            if (!reg) throw new Error(`window ref is not resolved for ${awTarget}`);
            const attached = await onTaskWindowAdded?.(awTaskId, awServer, reg.target, awLabel.trim(), true, reg.ref ? { ref: reg.ref } : undefined);
            if (attached && !attached.ok) return setAwError(attachFailure(attached.reason));
          } catch (err) {
            failTaskWindow(err);
            return;
          }
        } else {
          onConnect?.(registeredWindowTerminalRef(awServer, registered.id), numericProjectId);
        }
      } else {
        if (awAgent !== 'none') {
          const plannedAgentCmd = buildAgentCommand(awAgent, awAgentModel, agentPresets[awAgent]?.command || '', awNewCommand);
          if (!plannedAgentCmd.trim()) {
            setAwError(t('addWindow.agentCommandUnavailable'));
            return;
          }
        }
        // A host that starts the agent as a program (Windows) makes it the window's first pane in this one call; any other types it into the new shell afterwards.
        const agentCmd = awAgent !== 'none' ? buildAgentCommand(awAgent, awAgentModel, agentPresets[awAgent]?.command || '', awNewCommand) : '';
        const newWindowLaunch = buildNewWindowLaunch(awServerInfo?.hostProfile?.platform, awAgent, agentCmd, awWorkDir);
        const sessionName = awNewSession.trim();
        const beforeSessions = awSessionData[awServer] || [];
        const windowName = awNewWindowName.trim() || undefined;
        // The window starts in the chosen folder. A `launch` names it itself.
        const cwd = newWindowLaunch ? undefined : awWorkDir.trim() || undefined;
        // Only a session of the mux the window is created in counts (a same-named session of the other mux does not).
        const sessionExists = beforeSessions.some((s) => s.name === sessionName && sessionKindOf(s) === newKind);
        const serverPath = `/servers/${encodeURIComponent(awServer)}/mux/workspaces`;
        // A server without misao offers to install it (after the operator agrees) and creates the window once it is there.
        // The offer to install reads the body alone, so the status of the last attempt is kept beside it.
        let status = 0;
        const creation = await outcomeOf(withMisaoInstall(awServer, async () => {
          const answer = await apiWithStatus<MuxCreateResponse | { error: string }>(
            sessionExists ? `${serverPath}/${encodeURIComponent(sessionName)}/windows` : serverPath,
            {
              method: 'POST',
              body: JSON.stringify(sessionExists
                ? { name: windowName, kind: newKind, force, cwd, launch: newWindowLaunch }
                : { name: sessionName, windowName, kind: newKind, force, cwd, launch: newWindowLaunch }),
            },
          );
          status = answer.status;
          return answer.body;
        }).then((body) => ({ status, body })));
        if (creation.kind === 'unknown') {
          // The window may exist: the dialog closes so that the same request is not sent again without a look at the list.
          reportIncomplete([t('addWindow.createUnknown', { error: creation.reason })]);
        } else {
          const res = creation.body;
          if (isInsufficientResources(res)) {
            setAwResourceWarning({ resources: res.resources, retry: () => { setAwResourceWarning(null); void perform(true); } });
            return;
          }
          if (isWindowExists(res)) { setAwError(t('addWindow.windowExistsError')); return; }
          const failure = muxCreateFailureText(res, t) ?? (creation.kind === 'refused' ? creation.reason : null);
          if (failure !== null) { setAwError(failure); return; }
          // From here the window exists: whatever fails below, the dialog closes so that it is not created twice.
          await finishNewWindow(res as MuxCreateResponse, { sessionName, newKind, newWindowLaunch, agentCmd, force, effectiveProjectId, numericProjectId });
        }
      }
      setAddWindowOpen(false);
      closeQuickAddWindow();
      refreshWorkspace();
      refreshSessions?.();
    } finally {
      setAddWindowLoading(false);
    }
  }, [projectId, awEffectiveProjectId, awMode, awServer, awTarget, awLabel, awSelectedSession, awNewSession, awNewWindowName, awNewCommand, awWorkDir, awAgent, awAgentModel, awSessionData, muxKindModel, agentPresets, project, refreshWorkspace, refreshSessions, addWindowLoading, awTaskId, onConnect, finishNewWindow, onTaskWindowAdded, t, closeQuickAddWindow, withMisaoInstall, awServerInfo, reportIncomplete, attachFailure]);

  return {
    // State
    addWindowOpen,
    awMode,
    awServer,
    awTarget,
    awLabel,
    awSessionData,
    awOfflineServers,
    awSelectedSession,
    awNewSession,
    awNewWindowName,
    awNewCommand,
    awWorkDir,
    awAgent,
    awAgentModel,
    awWorkerModels,
    addWindowLoading,
    awError,
    agentPresets,
    agentPresetsLoading: agentDefsLoading,
    agentPresetsError: agentDefsError,
    awEffectiveProjectServers,
    awEffectiveProject,
    awResourceWarning,
    awQuickAddOpen,
    awQuickAddAgent,
    awQuickAddLoading,
    muxKindModel,

    // Setters
    setAddWindowOpen,
    setAwQuickAddOpen,
    setAwMode,
    setAwServer,
    setAwMuxChoice,
    setAwTarget,
    setAwLabel,
    setAwSelectedSession,
    setAwNewSession,
    setAwNewWindowName,
    setAwNewCommand,
    setAwWorkDir,
    setAwAgent,
    setAwAgentModel,
    setAwWorkerModels,
    setAddWindowLoading,
    setAwResourceWarning,

    // Callbacks
    handleAgentChange,
    openAddWindow,
    openQuickAddWindow,
    closeQuickAddWindow,
    loadMissingSessions,
    getWindowTargets,
    handleAddWindow,
  };
}
