import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TaskFormView from './TaskFormView';

const mocks = vi.hoisted(() => ({ api: vi.fn(), toast: vi.fn() }));
vi.mock('../api/client', () => ({ api: mocks.api }));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('../hooks/useUnitTypes', () => ({ useUnitTypes: () => ({ unitTypes: [{ name: 'dev' }] }), findUnitType: () => ({ phases: [{ name: 'planning' }, { name: 'pushing' }] }) }));
vi.mock('./BranchInput', () => ({ default: () => null }));
vi.mock('./DirectoryInput', () => ({ default: () => null }));
vi.mock('./IssueImportModal', () => ({
  default: ({ open, onSelect }: { open: boolean; onSelect: (i: unknown, r: unknown) => void }) => (open
    ? <button onClick={() => onSelect({ number: 7, title: 'imported title', body: 'imported body' }, { provider: 'github', owner: 'o', repoName: 'r' })}>pick-issue</button>
    : null),
}));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, o?: Record<string, unknown>) => (o?.ref ? `${key} ${o.ref}` : o?.base !== undefined ? `${key} ${o.base}/${o.target}/${o.work}` : key);
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

const SERVERS = [{ serverName: 'local', workingDirectory: '/w/local' }, { serverName: 'box', workingDirectory: '/w/box' }];
const UNITS = [{ id: 2, name: 'builder', unitType: 'dev' }];
const REPOS = [{ id: 4, provider: 'github', owner: 'o', repoName: 'r' }];
const approval = (over: Record<string, unknown> = {}) => ({
  title: 'imported title', description: 'imported body', fingerprint: 'fp', secretNames: ['API_KEY'],
  execution: { unitId: 2, unitName: 'builder', serverName: 'box', workingDirectory: '/w/box', branches: { base: '', target: '', work: '' }, phases: [{ phase: 'planning' }, { phase: 'pushing' }], repository: { owner: 'o', repoName: 'r' } },
  ...over,
});
let secretsFail = false;

const field = (label: string) => screen.getByText(label, { selector: 'label' }).parentElement!.querySelector('input, select, textarea') as HTMLInputElement;
const change = async (element: Element, value: string) => { await act(async () => { fireEvent.change(element, { target: { value } }); }); };
const click = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };
const sent = (path: string) => mocks.api.mock.calls.filter(([p, o]) => p === path && o?.method).map(([, o]) => [o.method, o.body && JSON.parse(o.body)]);

async function open(mode: 'create' | 'edit' = 'create', over: Record<string, unknown> = {}) {
  const onSaved = vi.fn();
  await act(async () => {
    render(<TaskFormView mode={mode} taskId={mode === 'edit' ? 4 : undefined} units={UNITS} repositories={REPOS} projectId={1} projectServers={SERVERS} onSaved={onSaved} onCancel={vi.fn()} {...over} />);
  });
  return { onSaved };
}

beforeEach(() => {
  vi.clearAllMocks();
  secretsFail = false;
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  mocks.api.mockImplementation(async (path: string, o?: RequestInit) => {
    if (path === '/projects/1/secrets') { if (secretsFail) throw new Error('down'); return [{ name: 'API_KEY' }]; }
    if (path === '/tasks' && o?.method) return { id: 9 };
    if (path === '/tasks/9/execution-approval') return approval();
    if (path === '/tasks/4' && !o?.method) return { title: 'stored', description: 'body', status: 'open', priority: 1, unitId: 2, reviewSubagent: { enabled: true, provider: 'codex', model: 'gpt' }, implementSubagent: null, sleepAfterPush: true };
    if (path.startsWith('/agents')) return [];
    return {};
  });
});

describe('タスクの作成・編集フォーム', () => {
  it('P0788 P0789 P0793: タイトルと説明・サーバー環境・自己レビューの最大回数を入れて作る', async () => {
    const { onSaved } = await open();
    await change(field('fields.title'), 'my title');
    await change(field('fields.description'), 'my description');
    await change(field('fields.serverEnvironment'), 'box');
    await change(field('fields.selfReviewMax'), '3');
    await click('form.createTask');
    expect(sent('/tasks')[0][1]).toMatchObject({ title: 'my title', description: 'my description', server_name: 'box', self_review_max_attempts: 3 });
    expect(onSaved).toHaveBeenCalledWith(9, 'my title');
  });

  it('P0789: サーバー環境が 1 つだけなら表示のみ', async () => {
    await open('create', { projectServers: [SERVERS[0]] });
    expect(screen.getByText('local')).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'local' })).toBeNull();
  });

  it('P0802 P0803: イシューを取り込むと取込元を出し、何が起きるかを平文で見せてから「承認して作成」する', async () => {
    await open('create', { defaultUnitId: 2 });
    await change(field('fields.serverEnvironment'), 'box');
    await click('form.importFromGitHub');
    await click('pick-issue');
    expect(screen.getByText('form.source o/r#7')).toBeInTheDocument();
    const banner = screen.getByRole('region');
    for (const text of ['imported title', 'imported body', 'builder', 'box', '/w/box', 'planning → pushing', 'o/r', 'API_KEY', 'executionApproval.branchesValue —/—/—']) {
      expect(banner).toHaveTextContent(text);
    }
    await click('form.createTaskApproved');
    expect(sent('/tasks')[0][1]).toMatchObject({ title: 'imported title', source: 'github', source_ref: 'o/r#7' });
    expect(sent('/tasks/9/approve-execution')).toEqual([['POST', { approved: true, fingerprint: 'fp', origin: 'creation_form' }]]);
  });

  it('P0804: シークレット名が読めないときは理由と「再試行」を出し、事前承認はできない', async () => {
    secretsFail = true;
    await open('create', { initial: { title: 't', source: { source: 'github', sourceRef: 'o/r#1' } } });
    expect(screen.getByText('untrustedImport.secretsLoadError')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'form.createTaskApproved' })).toBeNull();
    secretsFail = false;
    await click('untrustedImport.secretsRetry');
    expect(screen.getByText('API_KEY')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'form.createTaskApproved' })).toBeInTheDocument();
  });

  it('P0806: 編集を開くと今の内容と上書き指定を読み込んで表示する', async () => {
    await open('edit');
    expect(field('fields.title')).toHaveValue('stored');
    expect(field('fields.description')).toHaveValue('body');
    expect(screen.getByText('subagent.overrideLabel').parentElement!.querySelector('input')).toBeChecked();
    expect(screen.getByText('sleep.overrideLabel').parentElement!.querySelector('input')).toBeChecked();
  });
});
