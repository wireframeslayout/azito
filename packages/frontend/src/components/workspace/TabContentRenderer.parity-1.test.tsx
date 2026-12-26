import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TabContentRenderer from './TabContentRenderer';

const mocks = vi.hoisted(() => ({
  terminalMounts: 0,
  servers: { servers: [], serversLoaded: true, serversError: null as string | null, refresh: vi.fn(async () => []) },
}));
vi.mock('react-router-dom', async (importOriginal) => ({ ...await importOriginal<typeof import('react-router-dom')>(), useNavigate: () => vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, o?: Record<string, string>) => [key, o?.reason].filter(Boolean).join(' ');
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
vi.mock('../../hooks/useAgentActivity', () => ({ useAgentActivity: () => ({ entries: new Map() }) }));
vi.mock('../../hooks/useServerStatuses', () => ({ useServerStatuses: () => mocks.servers }));
vi.mock('../../hooks/useServerPath', () => ({ useServerPathApi: () => () => null }));
vi.mock('../WindowStatusDropdown', () => ({ findWindow: () => null }));
vi.mock('../TerminalContainer', async () => {
  const { useEffect } = await import('react');
  return { TerminalContainer: () => { useEffect(() => { mocks.terminalMounts++; }, []); return <div>terminal</div>; } };
});
vi.mock('../TaskFormView', () => ({
  default: ({ onSaved, onCancel }: { onSaved: (id: number, title: string) => void; onCancel: () => void }) => (
    <><button onClick={() => onSaved(9, 'made')}>save-form</button><button onClick={onCancel}>cancel-form</button></>
  ),
}));

const props = () => ({
  isVisible: true, tabs: [], allUnits: [], tasks: [], allTasks: [], allProjects: [], project: null, projectServers: [], sessionData: {}, currentProjectId: 1,
  closeTab: vi.fn(), refreshWorkspace: vi.fn(), openTaskRaw: vi.fn(), openTask: vi.fn(), switchSidebarMode: vi.fn(),
});

beforeEach(() => { mocks.terminalMounts = 0; mocks.servers.serversLoaded = true; mocks.servers.serversError = null; });

describe('タブの中身', () => {
  it('P0201: 端末のタブは隠れていると描かず、見えたときに接続して出す', () => {
    const tab = { id: 'terminal:a::s:w', type: 'terminal', serverName: 'a', target: 's:w' } as never;
    const p = props();
    const view = render(<TabContentRenderer {...(p as never as Parameters<typeof TabContentRenderer>[0])} tab={tab} isVisible={false} />);
    expect(screen.queryByText('terminal')).toBeNull();
    view.rerender(<TabContentRenderer {...(p as never as Parameters<typeof TabContentRenderer>[0])} tab={tab} isVisible />);
    expect(screen.getByText('terminal')).toBeInTheDocument();
    view.rerender(<TabContentRenderer {...(p as never as Parameters<typeof TabContentRenderer>[0])} tab={tab} isVisible={false} />);
    view.rerender(<TabContentRenderer {...(p as never as Parameters<typeof TabContentRenderer>[0])} tab={tab} isVisible />);
    expect(mocks.terminalMounts).toBe(2);
  });

  it('P0203: サーバー一覧が取れないときは理由と「再試行」を出す', async () => {
    mocks.servers.serversLoaded = false;
    mocks.servers.serversError = 'hub is down';
    const tab = { id: 'file:a::/x', type: 'file', serverName: 'a', filePath: '/x' } as never;
    render(<TabContentRenderer {...(props() as never as Parameters<typeof TabContentRenderer>[0])} tab={tab} />);
    expect(document.body.textContent).toContain('hub is down');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /retry/i })); });
    expect(mocks.servers.refresh).toHaveBeenCalled();
  });

  it('P0206: タスクのフォームを保存すると作ったタスクを開き、取り消すと一覧へ戻る', () => {
    const tab = { id: 'taskForm:create', type: 'task-form', taskFormData: { mode: 'create' } } as never;
    const p = props();
    render(<TabContentRenderer {...(p as never as Parameters<typeof TabContentRenderer>[0])} tab={tab} />);
    fireEvent.click(screen.getByText('save-form'));
    expect(p.closeTab).toHaveBeenCalledWith('taskForm:create');
    expect(p.openTaskRaw).toHaveBeenCalledWith(9, 'made', 1, 'workspace');
    fireEvent.click(screen.getByText('cancel-form'));
    expect(p.switchSidebarMode).toHaveBeenCalledWith('tasks');
  });
});
