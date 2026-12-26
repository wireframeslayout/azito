import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import GlobalPageShell from './GlobalPageShell';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});
vi.mock('./GlobalPageLayout', () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('../ReadScopeGate', () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
const list = vi.hoisted(() => (kind: string, open: string) => ({ default: (props: any) => <>
  <p>{kind} list</p><button onClick={() => props[open]('x1')}>open</button><button onClick={props.onCreate}>create</button>
</> }));
const form = vi.hoisted(() => (kind: string) => ({ default: (props: any) => <>
  <p>{kind} form {props.mode} {props.unitId ?? props.sidekickName}</p><button onClick={props.onSaved}>save</button><button onClick={props.onCancel}>cancel</button>
</> }));
vi.mock('../../pages/Units', () => list('unit', 'onOpenUnit'));
vi.mock('../../pages/Sidekicks', () => list('sidekick', 'onOpenSidekick'));
vi.mock('../UnitFormView', () => form('unit'));
vi.mock('../SidekickFormView', () => form('sidekick'));

function Path() { return <output>{useLocation().pathname}</output>; }
const show = (path: string) => render(<MemoryRouter initialEntries={[path]}><GlobalPageShell /><Path /></MemoryRouter>);
const at = () => screen.getByRole('status').textContent;
const press = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }));

it.each([
  ['P1129', 'sidekick', '/sidekicks', '/sidekicks/x1/edit', 'x1'],
  ['P1130', 'unit', '/units', '/units/7/edit', '7'],
])('%s: %s の一覧・新規・編集を URL で開き、保存や取消で一覧へ戻る', async (_id, kind, root, edit, name) => {
  for (const leave of ['save', 'cancel']) {
    for (const [path, shown] of [[`${root}/new`, `${kind} form create`], [edit, `${kind} form edit ${name}`]]) {
      const view = show(path);
      expect(await screen.findByText(shown)).toBeInTheDocument();
      await press(leave);
      expect(await screen.findByText(`${kind} list`)).toBeInTheDocument();
      expect(at()).toBe(root);
      view.unmount();
    }
  }
  show(root);
  await press('create');
  expect(await screen.findByText(`${kind} form create`)).toBeInTheDocument();
  expect(at()).toBe(`${root}/new`);
});
