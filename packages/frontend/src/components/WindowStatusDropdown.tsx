import { useState, useEffect, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';
import type { Window, Task, Project } from '../pages/workspace/types';
import { resolveWindowRegistrationRef, muxRefJson, type TerminalRef } from '../lib/terminalRef';
import type { MuxDriverKind } from '@azito/shared';
import type { Session } from '../pages/workspace/types';
import { useCloseOnBack } from '../hooks/useCloseOnBack';
import type { ServerStatus } from '../hooks/useServerManagement';
import { useToast } from '../hooks/useToast';
import { useServerStatuses } from '../hooks/useServerStatuses';
import { findSessionWindow } from '../lib/windowMatch';
import { fetchSessionListing, type SessionListing } from '../lib/fetchServerSessions';
import { useAgentDefinitions } from '../hooks/useAgentDefinitions';
import { AgentIcon } from './ui/AgentIcons';
import { Icon } from './ui/Icon';
import { MenuItemContent } from './ui/MenuItemContent';
import type { ContextMenuItem } from './ContextMenu';
import { resolveWindowTitle, formatWindowTitleLine } from '@azito/shared';

interface WindowStatusDropdownProps {
  serverName: string;
  target: string;
  /** Sessions of this server — the source of the window's ref when registering. */
  sessions?: Session[];
  /** Mux kind of the server (undefined while the server list is unknown); decides how a window is registered. */
  muxKind?: MuxDriverKind;
  /** The terminal this dropdown sits on; finds the window row by windowId / ref (a ref-only misao row has no window-name target). */
  terminalRef?: TerminalRef;
  project: Project | null;
  allTasks: Task[];
  /** Owner context for registering an untracked window (task takes precedence). */
  taskId?: number;
  projectId?: number;
  onOpenTask?: (taskId: number, title: string) => void;
  /** Called after this dropdown registers a window or changes its type. */
  onChanged?: () => void;
  /** Turns the window's messaging on and off; null or absent where that is not offered. */
  messaging?: ContextMenuItem | null;
}

export function findWindow(serverName: string, target: string, project: Project | null, allTasks: Task[], terminalRef?: TerminalRef): Window | null {
  if (terminalRef) {
    const matcher = (w: Window): boolean => {
      if (w.serverName !== serverName) return false;
      if (terminalRef.kind === 'windowId') return w.id === terminalRef.windowId;
      return muxRefJson(w.muxRef) === terminalRef.ref;
    };
    const sources: Window[][] = [];
    if (project) sources.push(project.windows);
    for (const task of allTasks) { if (task.windows) sources.push(task.windows); }
    for (const wins of sources) {
      const match = wins.find(matcher);
      if (match) return match;
    }
  }

  const targetBase = target.includes('.') ? target.split('.')[0] : target;

  if (project) {
    const match = project.windows.find((w) => {
      const wBase = w.tmuxTarget.includes('.') ? w.tmuxTarget.split('.')[0] : w.tmuxTarget;
      return w.serverName === serverName && wBase === targetBase;
    });
    if (match) return match;
  }

  for (const task of allTasks) {
    if (!task.windows) continue;
    const match = task.windows.find((w) => {
      const wBase = w.tmuxTarget.includes('.') ? w.tmuxTarget.split('.')[0] : w.tmuxTarget;
      return w.serverName === serverName && wBase === targetBase;
    });
    if (match) return match;
  }

  return null;
}

type LiveWindowStatus = 'online' | 'offline' | 'sleeping';

const STATUS_DOT_COLOR: Record<LiveWindowStatus, string> = { online: 'var(--success)', offline: 'var(--danger)', sleeping: 'var(--text-dim)' };

/**
 * Null = not known (server still being checked, no session list, or the window's mux could not be listed): nothing is
 * claimed then. `confirmation` is a listing asked for when `sessions` do not have the window.
 */
function resolveWindowStatus({ win, serverStatus, sessions, confirmation }: {
  win: Window;
  serverStatus: ServerStatus['status'] | undefined;
  sessions: Session[] | undefined;
  confirmation: SessionListing<Session> | null;
}): LiveWindowStatus | null {
  if (win.sleeping) return 'sleeping';
  if (serverStatus === 'offline') return 'offline';
  if (serverStatus !== 'online' || !sessions) return null;
  const match = findSessionWindow(win, sessions);
  if (match) return match.session.stale ? null : 'online';
  if (!confirmation) return null;
  if (findSessionWindow(win, confirmation.sessions)) return 'online';
  const isMuxUnlisted = confirmation.unavailable.some((u) => !win.muxRef || u.kind === win.muxRef.kind);
  return isMuxUnlisted ? null : 'offline';
}

/**
 * A list without the window does not say why: its mux may not have been listed at all (the sessions passed around keep
 * no record of that when there was no earlier list). So the server is asked again, with what it could not list.
 */
function useListingConfirmation(serverName: string, isNeeded: boolean, sessions: Session[] | undefined): SessionListing<Session> | null {
  const [confirmation, setConfirmation] = useState<SessionListing<Session> | null>(null);
  useEffect(() => {
    setConfirmation(null);
    if (!isNeeded) return;
    let isCancelled = false;
    fetchSessionListing<Session>(serverName)
      .then((listing) => { if (!isCancelled) setConfirmation(listing); })
      // The status stays unknown (no row) when the server cannot be asked.
      .catch((err) => console.warn('[WindowStatusDropdown] session listing failed:', serverName, err));
    return () => { isCancelled = true; };
  }, [serverName, isNeeded, sessions]);
  return confirmation;
}

interface ApiFailureBody { error?: string; message?: string }

/** `api()` resolves with the body of an HTTP error instead of throwing: a refused action must not read as done. */
async function requestAction<T extends object>(path: string, options: RequestInit): Promise<T> {
  const body = await api<T & ApiFailureBody>(path, options);
  if (body.error) throw new Error(body.message ?? body.error);
  return body;
}

/** Real-data ownership check (Issue #28 Phase D-2) — a window is task-owned iff the `windows` row itself says so, never inferred from which screen happened to render it. */
export function isTaskOwnedWindow(win: Pick<Window, 'ownerType' | 'taskId'> | null | undefined): boolean {
  return !!win && win.ownerType === 'task' && win.taskId != null;
}

function findTaskForWindow(win: Window, allTasks: Task[]): Task | null {
  if (!isTaskOwnedWindow(win)) return null;
  return allTasks.find((t) => t.id === win.taskId) ?? null;
}

function InfoRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '3px 0', gap: 12 }}>
      <span style={{ color: 'var(--text-dim)', fontSize: 'var(--font-sm)', flexShrink: 0 }}>{label}</span>
      <span style={{ color: 'var(--text)', fontSize: 'var(--font-sm)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'right' }}>
        {children}
      </span>
    </div>
  );
}

function ActionButton({ label, icon, onClick, loading, disabled, title }: { label: string; icon: React.ReactNode; onClick: () => void; loading?: boolean; disabled?: boolean; title?: string }) {
  const { t } = useTranslation('common');
  const inactive = loading || disabled;
  return (
    <button
      onClick={onClick}
      disabled={inactive}
      title={title}
      className={inactive ? 'raised-surface' : 'raised-surface row-hover'}
      style={{
        display: 'flex', alignItems: 'center', gap: 6,
        padding: '6px 10px', borderRadius: 'var(--radius-sm)', fontSize: 'var(--font-sm)',
        background: 'var(--bg-elevated)', border: '1px solid var(--border)',
        color: inactive ? 'var(--text-dim)' : 'var(--text)',
        cursor: inactive ? 'not-allowed' : 'pointer',
        opacity: inactive ? 0.6 : 1,
      }}
    >
      <span style={{ display: 'inline-flex', alignItems: 'center' }}>{icon}</span>
      {loading ? t('actions.processing') : label}
    </button>
  );
}

export function WindowStatusDropdown({ serverName, target, sessions, muxKind, terminalRef, project, allTasks, taskId, projectId, onOpenTask, onChanged, messaging }: WindowStatusDropdownProps) {
  const { showToast } = useToast();
  const { t } = useTranslation(['workspace', 'common']);
  const [open, setOpen] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [editingType, setEditingType] = useState(false);
  const [selectedType, setSelectedType] = useState('terminal');
  const ref = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const [panelStyle, setPanelStyle] = useState<React.CSSProperties>({});

  const { agents: agentDefs } = useAgentDefinitions('worker');
  const typeOptions = [
    { value: 'terminal', label: t('common:labels.terminal') },
    ...agentDefs.filter((d) => d.launchable).map((d) => ({ value: d.type, label: d.label })),
  ];

  const win = findWindow(serverName, target, project, allTasks, terminalRef);
  // tmux keeps its target-derived ref; other mux kinds use the ref the server reported (never a synthesised tmux ref).
  const registerRef = resolveWindowRegistrationRef({ muxKind, target, terminalRef, sessions });
  const task = win ? findTaskForWindow(win, allTasks) : null;
  const { statuses } = useServerStatuses();
  const serverStatus = statuses[serverName]?.status;
  const isUnlisted = !!win && serverStatus === 'online' && !!sessions && !findSessionWindow(win, sessions);
  const confirmation = useListingConfirmation(serverName, open && isUnlisted, sessions);
  const liveStatus = win ? resolveWindowStatus({ win, serverStatus, sessions, confirmation }) : null;

  useCloseOnBack(open, () => {
    setOpen(false);
    btnRef.current?.focus();
  });

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  const handleToggle = useCallback(() => {
    if (!open && btnRef.current) {
      const rect = btnRef.current.getBoundingClientRect();
      const panelWidth = 300;
      const panelHeight = 280;
      const spaceBelow = window.innerHeight - rect.bottom;
      const right = Math.max(8, window.innerWidth - rect.right);
      const adjustedRight = Math.max(8, Math.min(right, window.innerWidth - panelWidth - 8));
      const vertical = spaceBelow < panelHeight
        ? { bottom: window.innerHeight - rect.top + 4 }
        : { top: rect.bottom + 4 };
      setPanelStyle({ ...vertical, right: adjustedRight });
    }
    setOpen(!open);
  }, [open]);

  const handleCaptureSession = useCallback(async () => {
    if (!win) return;
    setActionLoading(true);
    try {
      const res = await requestAction<{ agentSessionId?: string }>(`/windows/${win.id}/capture-session`, { method: 'POST' });
      showToast(res.agentSessionId ? t('windowStatus.sessionIdToast', { id: res.agentSessionId.slice(0, 8) }) : t('windowStatus.sessionCaptured'));
      onChanged?.();
    } catch (e) {
      showToast(t('windowStatus.failed', { error: (e as Error).message }), { error: true });
    } finally {
      setActionLoading(false);
    }
  }, [win, showToast, onChanged, t]);

  const handleCapturePanes = useCallback(async () => {
    if (!win) return;
    setActionLoading(true);
    try {
      await requestAction(`/windows/${win.id}/capture-panes`, { method: 'POST' });
      showToast(t('windowStatus.panesCaptured'));
      onChanged?.();
    } catch (e) {
      showToast(t('windowStatus.failed', { error: (e as Error).message }), { error: true });
    } finally {
      setActionLoading(false);
    }
  }, [win, showToast, onChanged, t]);

  const handleCopySessionId = useCallback(() => {
    if (!win?.agentSessionId) return;
    navigator.clipboard.writeText(win.agentSessionId).then(() => {
      showToast(t('windowStatus.copied'));
    });
  }, [win, showToast, t]);

  const handleChangeType = useCallback(async (newType: string) => {
    if (!win) return;
    setActionLoading(true);
    try {
      await requestAction(`/windows/${win.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          window_type: newType === 'terminal' ? 'terminal' : 'agent',
          worker_type: newType === 'terminal' ? null : newType,
        }),
      });
      showToast(t('windowStatus.typeUpdated'));
      setEditingType(false);
      onChanged?.();
    } catch (e) {
      showToast(t('windowStatus.failed', { error: (e as Error).message }), { error: true });
    } finally {
      setActionLoading(false);
    }
  }, [win, showToast, onChanged, t]);

  const handleRegister = useCallback(async () => {
    setActionLoading(true);
    try {
      if (!registerRef) throw new Error(t('windowStatus.refUnresolved'));
      const body: Record<string, unknown> = {
        server_name: serverName,
        ref: registerRef,
        window_type: selectedType === 'terminal' ? 'terminal' : 'agent',
        worker_type: selectedType === 'terminal' ? null : selectedType,
      };
      const path = taskId ? `/tasks/${taskId}/windows` : `/projects/${projectId}/windows`;
      await requestAction(path, { method: 'POST', body: JSON.stringify(body) });
      showToast(t('windowStatus.registered'));
      onChanged?.();
    } catch (e) {
      showToast(t('windowStatus.failed', { error: (e as Error).message }), { error: true });
    } finally {
      setActionLoading(false);
    }
  }, [serverName, registerRef, selectedType, taskId, projectId, showToast, onChanged, t]);

  const icon = win?.workerType ? <AgentIcon workerType={win.workerType} windowType="agent" size={13} /> : null;
  const label = win
    ? (win.windowType === 'agent' ? (win.workerType ?? 'agent') : t('common:labels.terminal'))
    : t('windowStatus.untracked');
  const triggerIcon = icon || (win ? '\u{2400}' : '?');

  return (
    <div ref={ref}>
      <button
        className={open ? 'raised-surface' : undefined}
        ref={btnRef}
        onClick={handleToggle}
        aria-expanded={open}
        aria-haspopup="true"
        aria-label={t('windowStatus.title')}
        style={{
          display: 'flex', alignItems: 'center', gap: 4,
          padding: '2px 8px', borderRadius: 'var(--radius-sm)', height: 24,
          border: '1px solid transparent', background: open ? 'var(--bg-hover, rgba(255,255,255,0.06))' : 'transparent',
          color: 'var(--text-dim)', cursor: 'pointer', fontSize: 'var(--font-sm)', whiteSpace: 'nowrap',
          transition: 'background 0.15s, border-color 0.15s',
        }}
      >
        <span style={{ fontSize: 'var(--font-md)', display: 'inline-flex', alignItems: 'center' }}>{triggerIcon}</span>
        <span>{label}</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', marginLeft: 1 }}><Icon name="chevron-down" size={14} /></span>
      </button>

      {open && (
        <div
          role="menu"
          style={{
            position: 'fixed', zIndex: 300,
            minWidth: 'min(280px, calc(100vw - 16px))', maxWidth: 'min(360px, calc(100vw - 16px))', borderRadius: 'var(--radius-md)',
            background: 'var(--bg-card, #1e1e2e)', border: '1px solid var(--border)',
            boxShadow: '0 4px 16px rgba(0,0,0,0.4)',
            overflow: 'hidden',
            ...panelStyle,
          }}
        >
          <div style={{
            padding: '8px 12px', borderBottom: '1px solid var(--border)',
            fontSize: 'var(--font-xs)', fontWeight: 600, color: 'var(--text-dim)',
            textTransform: 'uppercase', letterSpacing: '0.05em',
          }}>
            {t('windowStatus.title')}
          </div>

          {!win ? (
            <div style={{ padding: '12px' }}>
              <InfoRow label="tmux">
                <span style={{ fontFamily: 'monospace', fontSize: 'var(--font-xs)' }}>{target}</span>
              </InfoRow>
              <InfoRow label={t('windowStatus.rowStatus')}>
                <span style={{ color: 'var(--text-dim)' }}>{t('windowStatus.notRegistered')}</span>
              </InfoRow>
              {(taskId || projectId) ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, paddingTop: 8, marginTop: 8, borderTop: '1px solid var(--border)' }}>
                  <select
                    aria-label={t('windowStatus.type')}
                    value={selectedType}
                    onChange={(e) => setSelectedType(e.target.value)}
                    disabled={actionLoading}
                    style={{
                      flex: 1, fontSize: 'var(--font-sm)', padding: '4px 6px', borderRadius: 'var(--radius-sm)',
                      background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--text)',
                    }}
                  >
                    {typeOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                  <ActionButton icon={<Icon name="plus" size={16} />} label={t(taskId ? 'windowStatus.registerToTask' : 'windowStatus.registerToProject')} onClick={handleRegister} loading={actionLoading} disabled={!registerRef} title={registerRef ? undefined : t('windowStatus.waitingForWindow')} />
                </div>
              ) : (
                <div style={{ paddingTop: 8, fontSize: 'var(--font-xs)', color: 'var(--text-dim)' }}>
                  {t('windowStatus.openToRegister')}
                </div>
              )}
            </div>
          ) : (
            <>
              <div style={{ padding: '8px 12px' }}>
                {win.id != null && (() => {
                  const display = resolveWindowTitle({
                    id: win.id, label: win.label, labelSource: win.labelSource,
                    workerType: win.workerType, windowType: win.windowType,
                    tmuxTarget: win.tmuxTarget,
                  });
                  return (
                    <InfoRow label={t('windowStatus.rowWindow')}>{formatWindowTitleLine(display)}</InfoRow>
                  );
                })()}
                <InfoRow label="tmux">
                  <span style={{ fontFamily: 'monospace', fontSize: 'var(--font-xs)' }}>
                    {win.tmuxTarget}
                  </span>
                </InfoRow>
                <InfoRow label={t('windowStatus.rowType')}>
                  {editingType ? (
                    <select
                      aria-label={t('windowStatus.type')}
                      value={win.windowType === 'agent' ? (win.workerType ?? 'terminal') : 'terminal'}
                      onChange={(e) => handleChangeType(e.target.value)}
                      disabled={actionLoading}
                      autoFocus
                      onBlur={() => setEditingType(false)}
                      style={{
                        fontSize: 'var(--font-sm)', padding: '2px 4px', borderRadius: 'var(--radius-sm)',
                        background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--text)',
                      }}
                    >
                      {typeOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  ) : (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      {icon && <span>{icon}</span>}
                      {win.windowType === 'agent' ? `${win.workerType}` : t('common:labels.terminal')}
                      {win.workerModel && <span style={{ color: 'var(--text-dim)', fontSize: 'var(--font-xs)' }}>({win.workerModel.split('/').pop()?.split('[')[0]})</span>}
                      <button
                        onClick={(e) => { e.stopPropagation(); setEditingType(true); }}
                        title={t('windowStatus.changeType')}
                        aria-label={t('windowStatus.changeType')}
                        className="icon-btn"
                        style={{ border: 'none', cursor: 'pointer', color: 'var(--text-dim)', padding: 0, fontSize: 'var(--font-xs)' }}
                      >
                        <Icon name="edit" size={14} />
                      </button>
                    </span>
                  )}
                </InfoRow>

                {win.agentSessionId && (
                  <InfoRow label={t('windowStatus.rowSessionId')}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <span style={{ fontFamily: 'monospace', fontSize: 'var(--font-xs)' }}>{win.agentSessionId.slice(0, 13)}...</span>
                      <button
                        onClick={(e) => { e.stopPropagation(); handleCopySessionId(); }}
                        title={t('windowStatus.copySessionId')}
                        aria-label={t('windowStatus.copySessionId')}
                        className="icon-btn"
                        style={{ border: 'none', cursor: 'pointer', color: 'var(--text-dim)', padding: 0, fontSize: 'var(--font-sm)' }}
                      >
                        <Icon name="files" size={14} />
                      </button>
                    </span>
                  </InfoRow>
                )}
                {!win.agentSessionId && win.windowType === 'agent' && (
                  <InfoRow label={t('windowStatus.rowSessionId')}>
                    <span style={{ color: 'var(--text-dim)', fontStyle: 'italic' }}>{t('windowStatus.notCaptured')}</span>
                  </InfoRow>
                )}

                {win.workingDirectory && (
                  <InfoRow label={t('windowStatus.rowWorkingDir')}>
                    <span title={win.workingDirectory} style={{ fontFamily: 'monospace', fontSize: 'var(--font-xs)' }}>
                      {win.workingDirectory.length > 30 ? '...' + win.workingDirectory.slice(-28) : win.workingDirectory}
                    </span>
                  </InfoRow>
                )}

                {liveStatus && (
                  <InfoRow label={t('windowStatus.rowStatus')}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: '50%', background: STATUS_DOT_COLOR[liveStatus] }} />
                      {t(`windowStatus.${liveStatus}`)}
                    </span>
                  </InfoRow>
                )}
              </div>

              {(project || task) && (
                <div style={{ padding: '4px 12px 8px', borderTop: '1px solid var(--border)' }}>
                  {project && (
                    <InfoRow label={t('windowStatus.rowProject')}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <Icon name="files" size={16} /> {project.name}
                      </span>
                    </InfoRow>
                  )}
                  <InfoRow label={t('windowStatus.rowTask')}>
                    {task ? (
                      <button
                        onClick={() => { onOpenTask?.(task.id, task.title); setOpen(false); }}
                        style={{
                          background: 'none', border: 'none', cursor: 'pointer', color: 'var(--accent)',
                          padding: 0, fontSize: 'var(--font-sm)', display: 'inline-flex', alignItems: 'center', gap: 4,
                          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%',
                        }}
                        title={task.title}
                      >
                        <Icon name="tasks" size={16} /> #{task.id} {task.title.length > 20 ? task.title.slice(0, 20) + '...' : task.title} <Icon name="arrow-right" size={14} />
                      </button>
                    ) : (
                      <span style={{ color: 'var(--text-dim)' }}>—</span>
                    )}
                  </InfoRow>
                </div>
              )}

              {messaging && (
                <div style={{ padding: 'var(--space-1)', borderTop: '1px solid var(--border)' }}>
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={messaging.selected}
                    disabled={messaging.disabled}
                    className="menu-item row-hover"
                    // The focus goes to what stays on the screen: a dialog gives it back there.
                    onClick={() => { btnRef.current?.focus(); setOpen(false); messaging.onClick(); }}
                  >
                    <MenuItemContent item={messaging} />
                  </button>
                </div>
              )}

              {win.windowType === 'agent' && (
                <div style={{ padding: '8px 12px', borderTop: '1px solid var(--border)', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <ActionButton icon={<Icon name="refresh" size={16} />} label={t('windowStatus.captureSession')} onClick={handleCaptureSession} loading={actionLoading} />
                  <ActionButton icon={<Icon name="camera" size={16} />} label={t('windowStatus.capturePanes')} onClick={handleCapturePanes} loading={actionLoading} />
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
