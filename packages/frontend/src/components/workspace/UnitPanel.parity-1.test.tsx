import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import UnitPanel from './UnitPanel';

const mocks = vi.hoisted(() => ({ api: vi.fn(), navigate: vi.fn(), openTerminal: vi.fn() }));
vi.mock('../../api/client', () => ({ api: mocks.api, apiWithStatus: vi.fn() }));
vi.mock('react-router-dom', async (importOriginal) => ({ ...await importOriginal<typeof import('react-router-dom')>(), useNavigate: () => mocks.navigate }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, o?: Record<string, unknown>) => (o && 'count' in o ? `${key} ${o.count}` : key);
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
vi.mock('../../hooks/useUnitTypes', () => ({ useUnitTypes: () => ({ unitTypes: [] }), findUnitType: () => ({ phases: [{ name: 'testing', label: 'Testing' }] }) }));
vi.mock('../../hooks/useTerminalTargetOpener', () => ({ useOpenTerminalTarget: () => mocks.openTerminal }));

const UNIT = {
  id: 3, name: 'build unit', unitType: 'dev', workerType: 'claude', workerModel: 'opus', workerExtraArgs: '--x', workerExecutionMode: 'http-signal',
  selfReviewMaxAttempts: 3, reviewSubagent: { enabled: true, provider: 'codex', model: 'gpt' }, implementSubagent: null,
  phaseConfig: { testing: { enabled: false } }, systemPrompt: 'be careful',
};
const task = (id: number, status: string, day: number) => ({ id, title: `task${id}`, status, updatedAt: `2026-01-0${day}T00:00:00Z` });
const TASKS = [task(1, 'review', 3), task(2, 'in_progress', 1), task(3, 'review', 2)];

async function open(unit: Record<string, unknown> = {}) {
  const onOpenTask = vi.fn();
  const onBack = vi.fn();
  await act(async () => {
    render(<UnitPanel unitId={3} allUnits={[{ ...UNIT, ...unit }] as never} onOpenTask={onOpenTask} onBack={onBack} connectPane={vi.fn()} />);
  });
  return { onOpenTask, onBack };
}
const titles = () => screen.getAllByText(/^#\d task\d$/).map((e) => e.textContent);

beforeEach(() => {
  vi.clearAllMocks();
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  mocks.api.mockImplementation(async (path: string) => {
    if (path === '/tasks?unit_id=3') return TASKS;
    if (path === '/operations') return [{ unitId: 3, taskId: 2, target: 's:1', serverName: 'local', windowId: 9 }];
    return [];
  });
});

describe('Unit の詳細', () => {
  it('P0902: 名前・ワーカー/モデル/実行方式を出し、戻ると「編集」が働く', async () => {
    const { onBack } = await open();
    expect(screen.getByText('build unit')).toBeInTheDocument();
    expect(screen.getByText('claude / opus · http-signal')).toBeInTheDocument();
    fireEvent.click(screen.getByText('backLabel'));
    expect(onBack).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'detail.editUnit' }));
    expect(mocks.navigate).toHaveBeenCalledWith(expect.stringContaining('3'));
  });

  it('P0903: この Unit で実行中のタスクを出し、「端末」でその場を開く', async () => {
    await open();
    expect(screen.getByText('sections.nowRunning 1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'terminal' }));
    expect(mocks.openTerminal).toHaveBeenCalledWith({ serverName: 'local', target: 's:1', windowId: 9 });
  });

  it('P0904: 動き方（ワーカー・実行方式・自己レビュー・サブエージェント・工程の差し替え）を出す', async () => {
    await open();
    expect(screen.getByText('claude / opus')).toBeInTheDocument();
    expect(screen.getByText('http-signal')).toBeInTheDocument();
    expect(screen.getByText('stats.selfReviewMax 3')).toBeInTheDocument();
    expect(screen.getByText('stats.review → codex/gpt')).toBeInTheDocument();
    expect(screen.getByText('subagent.none')).toBeInTheDocument();
    expect(screen.getByText('Testing: off')).toBeInTheDocument();
  });

  it('P0905: システムプロンプトを開閉して読む', async () => {
    await open();
    const toggle = screen.getByRole('button', { name: /sections\.systemPrompt/ });
    expect(screen.queryByText('be careful')).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByText('be careful')).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(screen.queryByText('be careful')).toBeNull();
  });

  it('P0905: システムプロンプトが無ければ「なし」', async () => {
    await open({ systemPrompt: null });
    expect(screen.getByText('sections.systemPromptEmpty')).toBeInTheDocument();
  });

  it('P0906: タスクを実行中が先・更新順に並べ、状態の札（件数付き・複数選択）で絞り、押すと開く', async () => {
    const { onOpenTask } = await open();
    expect(titles().slice(-3)).toEqual(['#2 task2', '#1 task1', '#3 task3']);
    const review = screen.getByRole('button', { name: /\(2\)/ });
    const running = screen.getByRole('button', { name: /\(1\)/ });
    const running2 = () => screen.queryAllByText('#2 task2').length;
    const before = running2(); // once in "now running", once in the list
    fireEvent.click(review);
    expect(running2()).toBe(before - 1);
    fireEvent.click(running);
    expect(running2()).toBe(before);
    expect(review).toHaveAttribute('aria-pressed', 'true');
    expect(running).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByText('#3 task3'));
    expect(onOpenTask).toHaveBeenCalledWith(TASKS[2]);
  });
});
