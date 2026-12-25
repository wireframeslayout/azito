import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../../i18n';
import { ConfirmProvider } from '../../../hooks/useConfirm';
import { ToastProvider } from '../../../hooks/useToast';
import { HotkeyProvider } from '../../../hooks/useHotkeys';
import WikiSection from './WikiSection';

const mocks = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock('../../../api/contractClient', () => ({ callApiWithStatus: mocks.call }));

const PROJECT = { type: 'project' as const, projectId: 1 };
const PAGE = { scope: PROJECT, pageId: 'ports', title: 'ポート', kind: 'fact', reviewedOn: '2026-12-01', locked: false, unreviewedAutoUpdate: true, version: 'v1' };
const DETAIL_PAGE = {
  ...PAGE, source: 'docs', body: 'new\n', unreviewedChanges: [], autoApplyBlocked: true,
  changesSinceSeen: [{ type: 'remove', text: 'old' }, { type: 'add', text: 'new' }],
};
const proposal = (id: number, extra: object = {}) => ({
  id, scope: PROJECT, pageId: `p${id}`, title: `提案の題 ${id}`, status: 'pending', isNewPage: false,
  provenance: { by: 'agent', source: 'task #1', sessionId: 's-1' }, external: true, manualReasons: ['too_many_lines'],
  conflict: 'none', secretFindings: [], revision: 1, createdAt: '2026-12-25T00:00:00Z', decidedAt: null, ...extra,
});
const detail = (id: number, extra: object = {}) => ({
  ...proposal(id, extra),
  diff: [{ type: 'remove', text: 'a b' }, { type: 'add', text: 'a\u3000b', flags: { whitespaceOnly: true, unusualCharacters: ['U+3000'] } }],
  requiresUnseenConfirmation: false, unseenChanges: [], ...extra,
});

type Answers = Record<string, unknown>;
let answers: Answers;
const base = (): Answers => ({
  'GET /api/wiki/status': { available: true },
  'GET /api/wiki/pages': [PAGE],
  'GET /api/wiki/pages/:pageId': DETAIL_PAGE,
  'GET /api/wiki/proposals?pending': [proposal(1), proposal(2, { conflict: 'unknown' })],
  'GET /api/wiki/proposals?stale': [],
  'GET /api/wiki/proposals?failed': [],
  'GET /api/wiki/history': [],
  'GET /api/wiki/settings': { autoApplyEnabled: true, autoApplyMaxLines: 10 },
});

beforeAll(async () => {
  await i18n.changeLanguage('ja');
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
});
beforeEach(() => {
  answers = base();
  answers['GET /api/projects'] = [{ id: 1, name: '会員サイト' }];
  mocks.call.mockReset().mockImplementation(async (key: string, input?: { query?: { status?: string }; params?: { id?: string } }) => {
    if (key === 'GET /api/wiki/proposals') return { status: 200, body: answers[`${key}?${input!.query!.status}`] };
    if (key === 'GET /api/wiki/proposals/:id') {
      const id = Number(input!.params!.id);
      return { status: 200, body: answers[`detail ${id}`] ?? detail(id, id === 2 ? { conflict: 'unknown' } : {}) };
    }
    const answer = answers[key] ?? { operationId: 1 };
    return answer instanceof Error ? { status: 409, body: { error: answer.message, code: answer.message } } : { status: 200, body: answer };
  });
});

const show = async () => {
  render(<HotkeyProvider><ToastProvider><ConfirmProvider><WikiSection /></ConfirmProvider></ToastProvider></HotkeyProvider>);
  await act(async () => {});
};
const click = async (element: HTMLElement) => { await act(async () => { fireEvent.click(element); }); };
const openProposals = async () => { await click(screen.getByRole('tab', { name: /^提案/ })); };
const card = (title: string) => screen.getByText(title).closest('li')!;
/** The text of every alert (the toast region is one too). */
const alerts = () => screen.getAllByRole('alert').map((a) => a.textContent).join(' ');
const calls = (key: string) => mocks.call.mock.calls.filter(([k]) => k === key);

describe('states', () => {
  it('shows why the wiki is unavailable and what to do', async () => {
    answers['GET /api/wiki/status'] = { available: false, reason: 'Git was not found on the hub.' };
    await show();
    expect(alerts()).toContain('Git was not found');
    expect(alerts()).toContain('リトライ');
    expect(screen.queryByRole('tab')).toBeNull();
  });

  it('shows an empty wiki with the way to start', async () => {
    answers['GET /api/wiki/pages'] = [];
    await show();
    expect(screen.getByText('ページがありません')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '新規ページ' }).length).toBeGreaterThan(0);
  });

  it('offers a retry when loading fails', async () => {
    const answered = mocks.call.getMockImplementation()!;
    let offline = true;
    mocks.call.mockImplementation(async (key: string, input?: unknown) => {
      if (key === 'GET /api/projects' && offline) {
        offline = false;
        throw new Error('offline');
      }
      return answered(key, input);
    });
    await show();
    expect(alerts()).toContain('offline');
    await click(screen.getByRole('button', { name: 'リトライ' }));
    expect(screen.getByRole('tab', { name: 'ページ' })).toBeInTheDocument();
  });

  it('warns of a conflict nobody has looked at', async () => {
    answers['GET /api/wiki/history'] = [{ operationId: 1, scope: PROJECT, pageId: 'ports', title: 'ポート', kind: 'apply', status: 'conflict', auto: false, reverted: false, reviewed: false, commit: null, createdAt: '2026-12-25T00:00:00Z', proposalId: null, provenance: null }];
    await show();
    expect(alerts()).toContain('競合した変更 1 件');
  });
});

describe('a page', () => {
  it('marks as seen the version on screen, and allows automatic updates only when asked', async () => {
    await show();
    await click(screen.getByRole('button', { name: /ポート/ }));
    expect(screen.getByRole('heading', { name: 'ポート' })).toHaveFocus();
    await click(screen.getByRole('checkbox', { name: '自動反映を再開' }));
    await click(screen.getByRole('button', { name: '確認済みにする' }));
    expect(calls('POST /api/wiki/pages/:pageId/review')[0][1]).toMatchObject({ body: { version: 'v1', allowAuto: true } });
  });

  it('shows what going back removes and brings back before doing it', async () => {
    await show();
    await click(screen.getByRole('button', { name: /ポート/ }));
    await click(screen.getByRole('button', { name: '確認した所まで戻す' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('消える行 1・復活する行 1');
    expect(calls('POST /api/wiki/pages/:pageId/revert-to-seen')).toHaveLength(0);
    await click(within(dialog).getByRole('button', { name: '戻す' }));
    expect(calls('POST /api/wiki/pages/:pageId/revert-to-seen')[0][1]).toMatchObject({ body: { version: 'v1' } });
  });
});

describe('history', () => {
  const entry = { operationId: 7, scope: PROJECT, pageId: 'ports', title: 'ポート', kind: 'apply', status: 'done', auto: true, reverted: false, reviewed: false, commit: 'c', createdAt: '2026-12-25T00:00:00Z', proposalId: 1, provenance: null };

  it.each([[true, 'POST'], [false, 'none']])('shows what taking one change back does before doing it (revertible: %s)', async (revertible, sent) => {
    answers['GET /api/wiki/history'] = [entry];
    answers['GET /api/wiki/operations/:id/diff'] = { revertible, diff: [{ type: 'remove', text: 'added later' }, { type: 'add', text: 'was here' }] };
    await show();
    await click(screen.getByRole('tab', { name: '履歴' }));
    await click(screen.getByRole('button', { name: /の変更を戻す/ }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('消える行 1・復活する行 1');
    expect(dialog).toHaveTextContent('added later');
    expect(calls('POST /api/wiki/operations/:id/revert')).toHaveLength(0);
    await click(within(dialog).getByRole('button', { name: '戻す' }));
    expect(calls('POST /api/wiki/operations/:id/revert')).toHaveLength(sent === 'POST' ? 1 : 0);
  });
});

describe('proposals', () => {
  it('shows the marks of what cannot be seen, and lets only a looked-at, plain proposal be applied with others', async () => {
    await show();
    await openProposals();
    expect(screen.queryByRole('checkbox', { name: 'まとめて反映に選ぶ' })).toBeNull();
    await click(within(card('提案の題 1')).getByRole('button', { expanded: false }));
    expect(card('提案の題 1')).toHaveTextContent('U+3000');
    expect(card('提案の題 1')).toHaveTextContent('空白のみ');
    await click(within(card('提案の題 1')).getByRole('checkbox', { name: 'まとめて反映に選ぶ' }));
    await click(within(card('提案の題 2')).getByRole('button', { expanded: false }));
    expect(within(card('提案の題 2')).getByRole('checkbox', { name: 'まとめて反映に選ぶ' })).toBeDisabled();
    expect(card('提案の題 2')).toHaveTextContent('1 件ずつ: 食い違い');

    await click(screen.getByRole('button', { name: '1 件を反映' }));
    expect(calls('POST /api/wiki/proposals/:id/apply')).toHaveLength(1);
    expect(calls('POST /api/wiki/proposals/:id/apply')[0][1]).toEqual({ params: { id: '1' }, body: { revision: 1 } });
  });

  it('asks to confirm a possible secret and an unseen update before applying', async () => {
    answers['GET /api/wiki/proposals?pending'] = [proposal(1)];
    answers['detail 1'] = detail(1, {
      secretFindings: [{ field: 'body', line: 2, type: 'password_or_token', certainty: 'possible' }],
      requiresUnseenConfirmation: true, unseenChanges: [{ type: 'add', text: 'unseen line' }],
    });
    await show();
    await openProposals();
    await click(within(card('提案の題 1')).getByRole('button', { expanded: false }));
    const apply = screen.getByRole('button', { name: '反映' });
    expect(apply).toBeDisabled();
    expect(card('提案の題 1')).toHaveTextContent('本文 2 行目: パスワード・トークン');
    expect(card('提案の題 1')).toHaveTextContent('unseen line');
    await click(screen.getByRole('checkbox', { name: '表示の箇所を確認した' }));
    await click(screen.getByRole('checkbox', { name: '未確認の更新を確認した' }));
    await click(apply);
    expect(calls('POST /api/wiki/proposals/:id/apply')[0][1]).toEqual({ params: { id: '1' }, body: { revision: 1, acknowledgeSecrets: true, confirmUnseen: true } });
  });

  it('moves between cards with the arrow keys and lists what has to be submitted again', async () => {
    answers['GET /api/wiki/proposals?stale'] = [proposal(9, { status: 'stale' })];
    await show();
    await openProposals();
    const heads = screen.getAllByRole('button', { expanded: false });
    heads[0].focus();
    fireEvent.keyDown(heads[0], { key: 'ArrowDown' });
    expect(heads[1]).toHaveFocus();
    expect(card('提案の題 9')).toHaveTextContent('出し直しが必要');
    await click(screen.getByRole('button', { name: '「提案の題 9」の提案を閉じる' }));
    expect(calls('POST /api/wiki/proposals/:id/reject')[0][1]).toEqual({ params: { id: '9' } });
  });
});

it('shows the header of a page file as attributes, and hides no change of them', async () => {
  answers['GET /api/wiki/proposals?pending'] = [proposal(1)];
  answers['detail 1'] = detail(1, {
    diff: ['---', 'title: "x"'].map((text) => ({ type: 'same', text })).concat(
      [{ type: 'remove', text: 'kind: fact' }, { type: 'add', text: 'kind: rule' }, { type: 'same', text: '---' }, { type: 'same', text: '' }, { type: 'add', text: 'body line' }],
    ),
  });
  await show();
  await openProposals();
  await click(within(card('提案の題 1')).getByRole('button', { expanded: false }));
  expect(screen.getByRole('list', { name: '属性' })).toHaveTextContent('種類: 決まり');
  expect(screen.getByRole('list', { name: '差分' })).toHaveTextContent('body line');
  expect(screen.getByRole('list', { name: '差分' })).not.toHaveTextContent('---');
});

it('refuses a line limit outside 1 to 100', async () => {
  await show();
  await click(screen.getByRole('tab', { name: '設定' }));
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '0' } });
  expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
});
