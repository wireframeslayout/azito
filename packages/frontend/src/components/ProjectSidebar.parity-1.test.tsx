import { act, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ api: vi.fn(), navigate: vi.fn(), pwa: { canInstall: false, install: vi.fn() }, update: null as unknown }));
vi.mock('../api/client', () => ({ api: mocks.api, apiWithStatus: vi.fn() }));
vi.mock('react-router-dom', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-router-dom')>(),
  useNavigate: () => mocks.navigate,
  useLocation: () => ({ pathname: '/units' }),
}));
vi.mock('react-i18next', () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }), initReactI18next: { type: '3rdParty', init() {} } };
});
vi.mock('../hooks/usePwaInstall', () => ({ usePwaInstall: () => mocks.pwa }));
vi.mock('../hooks/useSystemUpdate', () => ({ useSystemUpdate: () => ({ status: mocks.update }) }));
vi.mock('./notifications/NotificationBell', () => ({ default: () => <button>bell</button> }));

const PROJECTS = [1, 2, 3, 4, 5, 6, 7, 8].map((id) => ({ id, name: `p${id}`, icon: id === 2 ? '🚀' : null, color: null }));
const pinned = () => JSON.parse(localStorage.getItem('project-rail-pinned') ?? '[]');
const railNames = () => screen.queryAllByRole('button').map((b) => b.getAttribute('title')).filter((n) => /^p\d$/.test(n ?? ''));
const rail = (name: string) => screen.getByTitle(name);
const choose = (name: string, item: string) => {
  fireEvent.contextMenu(rail(name));
  fireEvent.click(screen.getByRole('menuitem', { name: item }));
};

async function open() {
  const { default: ProjectSidebar } = await import('./ProjectSidebar');
  const view = render(<ProjectSidebar />);
  await screen.findByTitle('p1');
  return view;
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  localStorage.clear();
  mocks.pwa.canInstall = false;
  mocks.update = null;
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  window.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof ResizeObserver;
  mocks.api.mockImplementation(async (path: string) => {
    if (path === '/projects') return PROJECTS;
    if (path === '/usage') return { claude: { inputTokens: 1500, outputTokens: 2, cacheReadTokens: 0, cacheCreationTokens: 0, totalTokens: 1502, byModel: {} } };
    return {};
  });
});

describe('左端のレール', () => {
  it('P0015: プロジェクトを絵文字・頭文字で並べ、押すと切り替える', async () => {
    await open();
    expect(rail('p1')).toHaveTextContent('P');
    expect(rail('p2')).toHaveTextContent('🚀');
    fireEvent.click(rail('p2'));
    expect(mocks.navigate).toHaveBeenCalledWith('/workspace/2');
  });

  it('P0016 P0017: 右クリックでピン留めし、ピンを外す', async () => {
    await open();
    choose('p3', 'contextMenu.pin');
    expect(pinned()).toEqual([3]);
    expect(rail('p3')).toHaveAttribute('draggable', 'true');
    choose('p3', 'contextMenu.unpin');
    expect(pinned()).toEqual([]);
  });

  it('P0018: ピン留めを上へ・下へ移動する', async () => {
    await open();
    choose('p1', 'contextMenu.pin');
    choose('p2', 'contextMenu.pin');
    choose('p2', 'contextMenu.moveUp');
    expect(pinned()).toEqual([2, 1]);
    choose('p2', 'contextMenu.moveDown');
    expect(pinned()).toEqual([1, 2]);
  });

  it('P0019: ドラッグで並べ替え、差し込み先の線と、つまみ中の薄さを出す', async () => {
    await open();
    choose('p1', 'contextMenu.pin');
    choose('p2', 'contextMenu.pin');
    const dataTransfer = { setData: vi.fn(), effectAllowed: '' };
    fireEvent.dragStart(rail('p2'), { dataTransfer });
    expect(rail('p2').style.opacity).toBe('0.5');
    const over = createEvent.dragOver(rail('p1'), { dataTransfer });
    Object.defineProperty(over, 'clientY', { value: -1 });
    fireEvent(rail('p1'), over);
    expect(rail('p1').style.borderTop).toBe('2px solid var(--accent)');
    fireEvent.drop(rail('p1'), { dataTransfer });
    expect(pinned()).toEqual([2, 1]);
    expect(rail('p2').style.opacity).toBe('1');
  });

  it('P0020: 「…」で検索のポップオーバーを開き、選ぶと切り替える', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'sidebar.projectMenu' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'p8' } });
    fireEvent.click(screen.getByText('p8'));
    expect(mocks.navigate).toHaveBeenCalledWith('/workspace/8');
  });

  it('P0021: レールは留めたものと最近使ったものを先頭に6件で、一覧の変化の知らせで読み直す', async () => {
    localStorage.setItem('project-rail-pinned', '[8]');
    localStorage.setItem('project-rail-recent', '[7]');
    await open();
    expect(railNames()).toEqual(['p8', 'p7', 'p1', 'p2', 'p3', 'p4']);
    mocks.api.mockImplementation(async () => [{ id: 9, name: 'p9' }]);
    const { PROJECTS_CHANGED_EVENT } = await import('../lib/projectsChanged');
    await act(async () => { window.dispatchEvent(new Event(PROJECTS_CHANGED_EVENT)); });
    expect(railNames()).toEqual(['p9']);
  });

  it('P0022 P0023: ロゴでメニューを開き、「設定」で設定画面へ移る', async () => {
    await open();
    fireEvent.click(screen.getByTitle('sidebar.azitoMenu'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'common:navigation.settings' }));
    expect(mocks.navigate).toHaveBeenCalledWith('/settings/providers');
  });

  it('P0024: メニューの中で使用量を読み込んで出す', async () => {
    await open();
    fireEvent.click(screen.getByTitle('sidebar.azitoMenu'));
    fireEvent.click(screen.getByRole('button', { name: 'usage.ariaLabel' }));
    expect(await screen.findByText('Claude Code')).toBeInTheDocument();
    expect(screen.getAllByText('1.5K').length).toBeGreaterThan(1);
    expect(mocks.api).toHaveBeenCalledWith('/usage');
  });

  it('P0025: 「アプリをインストール」を押すとインストールを呼ぶ', async () => {
    mocks.pwa.canInstall = true;
    await open();
    fireEvent.click(screen.getByTitle('sidebar.azitoMenu'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'sidebar.installApp' }));
    expect(mocks.pwa.install).toHaveBeenCalled();
  });

  it('P0026: 新しい版があるとロゴに点を出す', async () => {
    mocks.update = { status: 'update-available' };
    await open();
    expect(screen.getByLabelText('sidebar.systemUpdate')).toBeInTheDocument();
  });

  it('P0027 P0028: 通知ベルを置き、全体ページのアイコンは現在地を強調して、押すと移る', async () => {
    await open();
    expect(screen.getByText('bell')).toBeInTheDocument();
    const { GLOBAL_NAV_ITEMS } = await import('./workspace/globalNavItems');
    const units = GLOBAL_NAV_ITEMS.find((i) => i.path === '/units')!;
    expect(screen.getByTitle(units.labelKey).style.color).toBe('var(--accent)');
    const other = GLOBAL_NAV_ITEMS.find((i) => i.path !== '/units')!;
    fireEvent.click(screen.getByTitle(other.labelKey));
    expect(mocks.navigate).toHaveBeenCalledWith(other.path);
  });
});
