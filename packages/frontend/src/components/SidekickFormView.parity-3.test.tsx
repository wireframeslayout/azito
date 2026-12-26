import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import SidekickFormView from './SidekickFormView';

const mocks = vi.hoisted(() => ({ api: vi.fn(), confirm: vi.fn(async () => true) }));
vi.mock('../api/client', () => ({ api: mocks.api, apiWithStatus: vi.fn() }));
vi.mock('../hooks/useConfirm', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('../hooks/useUnitTypes', () => ({ useUnitTypes: () => ({ unitTypes: [{ phases: [{ name: 'planning' }] }] }) }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});

const detail = { name: 'mine', description: 'd', tags: [], isDefault: false, layer: 'user', overridesBuiltin: false, dir: '/d', body: 'old', hasScripts: false, hasReferences: false };
const sent = () => mocks.api.mock.calls.filter(([, o]) => (o as RequestInit | undefined)?.method)
  .map(([path, o]) => [(o as RequestInit).method, path, (o as RequestInit).body ? JSON.parse((o as RequestInit).body as string) : undefined]);
const press = async (name: string | RegExp) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };
const type = (el: Element, value: string) => fireEvent.change(el, { target: { value } });

beforeEach(() => {
  vi.clearAllMocks();
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  mocks.api.mockImplementation(async (_path: string, options?: RequestInit) => (options?.method ? { ok: true } : detail));
});

describe('sidekick form', () => {
  it('P0891 P0892 P0893 P0894: タグの札・工程の既定・本文・スクリプトを入れて作成すると、その内容を POST する', async () => {
    const saved = vi.fn();
    render(<SidekickFormView mode="create" onSaved={saved} onCancel={vi.fn()} />);
    type(screen.getByPlaceholderText('form.namePlaceholder'), 'robin');
    type(screen.getByPlaceholderText('form.descriptionPlaceholder'), 'desc');
    const isDefault = screen.getByLabelText('form.defaultForPhase');
    expect(isDefault).toBeDisabled();
    const tags = screen.getByPlaceholderText('form.tagsPlaceholder');
    fireEvent.focus(tags);
    type(tags, 'plan');
    // The phase names are offered as candidates.
    expect(screen.getByRole('button', { name: /planning/ })).toBeInTheDocument();
    type(tags, 'planning');
    fireEvent.keyDown(tags, { key: 'Enter' });
    expect(isDefault).toBeEnabled();
    fireEvent.click(isDefault);
    const body = [...document.querySelectorAll('textarea')][0];
    expect(body.style.fontFamily).toContain('monospace');
    type(body, '# body');
    await press('form.addScript');
    await press('form.addScript');
    await press('form.addScript');
    const names = screen.getAllByPlaceholderText('form.scriptFilenamePlaceholder');
    const contents = screen.getAllByPlaceholderText('form.scriptContentPlaceholder');
    names.forEach((n, i) => { type(n, `s${i}.sh`); type(contents[i], `echo ${i}`); });
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'form.removeScriptLabel' })[1]); });
    await press('common:actions.create');
    expect(sent()).toEqual([['POST', '/sidekicks', {
      name: 'robin', description: 'desc', tags: ['planning'], isDefault: true, body: '# body',
      scripts: [{ filename: 's0.sh', content: 'echo 0' }, { filename: 's2.sh', content: 'echo 2' }],
    }]]);
    expect(saved).toHaveBeenCalledWith('robin');
  });

  it.each([
    [false, 'form.deleteSidekick', 'confirm.delete'],
    [true, 'form.revertToBuiltIn', 'confirm.revert'],
  ])('P0897: 上書き=%s のとき「%s」は確認のあと DELETE を送る', async (overridesBuiltin, label, title) => {
    mocks.api.mockImplementation(async (_path: string, options?: RequestInit) => (options?.method ? { ok: true } : { ...detail, overridesBuiltin }));
    const cancel = vi.fn();
    render(<SidekickFormView mode="edit" sidekickName="mine" onSaved={vi.fn()} onCancel={cancel} />);
    await act(async () => {});
    mocks.confirm.mockResolvedValueOnce(false);
    await press(label);
    expect(sent()).toEqual([]);
    await press(label);
    expect(mocks.confirm).toHaveBeenLastCalledWith(expect.objectContaining({ title, danger: true }));
    expect(sent()).toEqual([['DELETE', '/sidekicks/mine', undefined]]);
    expect(cancel).toHaveBeenCalled();
  });

  it('P0898: 保存・キャンセル・戻るが効く', async () => {
    const saved = vi.fn();
    const cancel = vi.fn();
    const back = vi.fn();
    render(<SidekickFormView mode="edit" sidekickName="mine" onSaved={saved} onCancel={cancel} onBack={back} backLabel="back-to-list" />);
    await act(async () => {});
    await press('common:actions.save');
    expect(sent()).toEqual([['PUT', '/sidekicks/mine', { description: 'd', tags: [], isDefault: false, body: 'old' }]]);
    expect(saved).toHaveBeenCalledWith('mine');
    await press('actions.cancel');
    expect(cancel).toHaveBeenCalled();
    await press('navigation.backTo');
    expect(back).toHaveBeenCalled();
  });

  it('P0898: 読み込み中と読み込み失敗を出す', async () => {
    let fail!: (e: Error) => void;
    mocks.api.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
    render(<SidekickFormView mode="edit" sidekickName="mine" onSaved={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'common:actions.save' })).toBeNull();
    await act(async () => fail(new Error('boom')));
    expect(screen.getByRole('alert')).toHaveTextContent('errors.loadFailed');
  });
});
