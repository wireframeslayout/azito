// The review of the wiki screen (#789).
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../../i18n';
import { ConfirmProvider } from '../../../hooks/useConfirm';
import { HotkeyProvider } from '../../../hooks/useHotkeys';
import { ToastProvider } from '../../../hooks/useToast';
import WikiSection from './WikiSection';

const mocks = vi.hoisted(() => ({ api: vi.fn(), call: vi.fn() }));
vi.mock('../../../api/client', () => ({ api: mocks.api }));
vi.mock('../../../api/contractClient', () => ({ callApiWithStatus: mocks.call }));
// The editor of the product needs a real layout: a text box stands in for it.
vi.mock('../../editor/CodeEditorView', () => ({
  default: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => <textarea aria-label="body" value={value} onChange={(e) => onChange(e.target.value)} />,
}));

const SCOPE = { type: 'global' as const };
const PAGE = { scope: SCOPE, pageId: 'p', title: '注意', kind: 'fact', reviewedOn: null, locked: false, unreviewedAutoUpdate: false, version: 'v1' };
const BODY = '![logo](https://tracker.example/x.png)\n<video src="https://tracker.example/v.mp4" poster="https://tracker.example/p.png"></video>\n<div style="background:url(https://tracker.example/s.png)">s</div>\n<svg><image href="https://tracker.example/i.png"/></svg>\n';
const proposal = (id: number, extra: object = {}) => ({
  id, scope: SCOPE, pageId: `p${id}`, title: `提案の題 ${id}`, status: 'pending', isNewPage: false,
  provenance: { by: 'agent', source: 'task #1' }, external: true, manualReasons: [], conflict: 'none', secretFindings: [], revision: 1,
  createdAt: '2026-12-25T00:00:00Z', decidedAt: null, ...extra,
});
const detail = (id: number, extra: object = {}) => ({ ...proposal(id, extra), diff: [{ type: 'add', text: 'x' }], requiresUnseenConfirmation: false, unseenChanges: [], ...extra });

type Input = { query?: { status?: string }; params?: { id?: string }; body?: Record<string, unknown> };
let answer: (key: string, input?: Input) => { status: number; body: unknown } | undefined;

beforeAll(async () => {
  await i18n.changeLanguage('ja');
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
});
beforeEach(() => {
  answer = () => undefined;
  mocks.api.mockReset().mockResolvedValue([]);
  mocks.call.mockReset().mockImplementation(async (key: string, input?: Input) => {
    const given = answer(key, input);
    if (given) return given;
    const plain: Record<string, unknown> = {
      'GET /api/wiki/status': { available: true },
      'GET /api/wiki/pages': [PAGE],
      'GET /api/wiki/pages/:pageId': { ...PAGE, source: 'docs', body: BODY, unreviewedChanges: [], changesSinceSeen: [], autoApplyBlocked: false },
      'GET /api/wiki/proposals': [],
      'GET /api/wiki/history': [],
      'POST /api/wiki/proposals': { proposalId: 5, pageId: 'p', autoApplied: false, operationId: null, manualReasons: ['manual_requested'] },
      'GET /api/wiki/proposals/:id': detail(5),
    };
    return { status: 200, body: plain[key] ?? { operationId: 1 } };
  });
});

const click = async (element: HTMLElement) => { await act(async () => { fireEvent.click(element); }); };
const calls = (key: string) => mocks.call.mock.calls.filter(([k]) => k === key);
const show = async () => {
  render(<HotkeyProvider><ToastProvider><ConfirmProvider><WikiSection /></ConfirmProvider></ToastProvider></HotkeyProvider>);
  await act(async () => {});
};
const save = async () => {
  await click(screen.getByRole('button', { name: /注意/ }));
  await click(screen.getByRole('button', { name: '編集' }));
  await screen.findByRole('textbox', { name: 'body' });
  fireEvent.change(screen.getByRole('textbox', { name: 'body' }), { target: { value: 'mine\n' } });
  await click(screen.getByRole('button', { name: '保存' }));
};

describe('saving a person\'s edit', () => {
  it('applies only the revision that was sent: a moved proposal goes to the difference', async () => {
    answer = (key) => (key === 'GET /api/wiki/proposals/:id' ? { status: 200, body: detail(5, { revision: 2 }) } : undefined);
    await show();
    await save();
    expect(calls('POST /api/wiki/proposals/:id/apply')).toHaveLength(0);
    expect(screen.getByRole('tab', { name: /^提案/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('goes on with the proposal already made when reading it failed', async () => {
    let broken = true;
    answer = (key) => (key === 'GET /api/wiki/proposals/:id' && broken ? { status: 500, body: { error: 'database is locked' } } : undefined);
    await show();
    await save();
    expect(screen.getAllByRole('alert').map((a) => a.textContent).join()).toContain('提案は作成済み');
    broken = false;
    await click(screen.getByRole('button', { name: '続ける' }));
    expect(calls('POST /api/wiki/proposals')).toHaveLength(1);
    expect(calls('POST /api/wiki/proposals/:id/apply')).toEqual([['POST /api/wiki/proposals/:id/apply', { params: { id: '5' }, body: { revision: 1 } }]]);
  });
});

it('loads nothing from outside until asked, and shows the address', async () => {
  await show();
  await click(screen.getByRole('button', { name: /注意/ }));
  const article = screen.getByRole('article');
  expect(article.querySelectorAll('img, video, source, image, iframe, [src], [poster], [style]')).toHaveLength(0);
  await click(within(article).getByRole('button', { name: /https:\/\/tracker\.example\/x\.png/ }));
  expect(article.querySelector('img')).toHaveAttribute('src', 'https://tracker.example/x.png');
});

const openProposal = async (extra: object) => {
  answer = (key, input) => {
    if (key === 'GET /api/wiki/proposals') return { status: 200, body: input!.query!.status === 'pending' ? [proposal(1, extra)] : [] };
    return key === 'GET /api/wiki/proposals/:id' ? { status: 200, body: detail(1, extra) } : undefined;
  };
  await show();
  await click(screen.getByRole('tab', { name: /^提案/ }));
  await click(screen.getByRole('button', { expanded: false }));
};

it('marks what cannot be seen in the attributes too', async () => {
  await openProposal({
    diff: [
      { type: 'same', text: '---' },
      { type: 'add', text: 'source: "a\u00a0b"', flags: { unusualCharacters: ['U+00A0'], whitespaceOnly: true } },
      { type: 'same', text: '---' },
    ],
  });
  const attributes = screen.getByRole('list', { name: '属性' });
  expect(attributes).toHaveTextContent('U+00A0');
  expect(attributes).toHaveTextContent('空白のみ');
});

it('shows the version of the source, and where in the provenance a possible secret is', async () => {
  await openProposal({
    provenance: { by: 'agent', source: 'task #1', sourceVersion: 'password: hunter2' },
    secretFindings: [{ field: 'provenance', line: 3, type: 'password_or_token', certainty: 'possible' }],
  });
  expect(screen.getByRole('region', { name: '提案元' }) ?? document.body).toHaveTextContent('password: hunter2');
  expect(document.body).toHaveTextContent('出所の版: パスワード・トークン');
});

it('says what was applied and what was not, and keeps the rest', async () => {
  answer = (key, input) => {
    if (key === 'GET /api/wiki/proposals') return { status: 200, body: input!.query!.status === 'pending' ? [proposal(1), proposal(2), proposal(3)] : [] };
    if (key === 'GET /api/wiki/proposals/:id') return { status: 200, body: detail(Number(input!.params!.id)) };
    if (key === 'POST /api/wiki/proposals/:id/apply' && input!.params!.id !== '1') return { status: 409, body: { error: 'x', code: 'page_changed' } };
    return undefined;
  };
  await show();
  await click(screen.getByRole('tab', { name: /^提案/ }));
  for (const id of [1, 2, 3]) {
    const card = screen.getByText(`提案の題 ${id}`).closest('li')!;
    await click(within(card).getByRole('button', { expanded: false }));
    await click(within(card).getByRole('checkbox', { name: 'まとめて反映に選ぶ' }));
  }
  await click(screen.getByRole('button', { name: '3 件を反映' }));
  const result = screen.getByRole('region', { name: 'まとめて反映の結果' });
  expect(result).toHaveTextContent('成功 1・失敗 2');
  expect(result).toHaveTextContent('提案の題 2');
  expect(result).toHaveTextContent('提案の題 3');
  expect(screen.getByRole('button', { name: '2 件を反映' })).toBeInTheDocument();
});
