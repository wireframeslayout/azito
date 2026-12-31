import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import type { OpenPlace } from '../frame/next/tabs/tabTypes';
import { PLUS_ITEMS, type PlusItem } from './plusItems';
import PlusMenu from './PlusMenu';
import type { ThreadDetail } from './threadTypes';

const mocks = vi.hoisted(() => ({ isMobile: false }));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => mocks.isMobile }));

const thread = { id: 612 } as ThreadDetail;
const run = vi.fn();
const open = vi.fn();
/** The table as it is, with a row a later kind would add. */
const items: PlusItem[] = [...PLUS_ITEMS, { key: 'later', labelKey: 'thread.rename', icon: 'plus', run }];

function mount({ canOpen = () => true, isNarrow = false }: { canOpen?: (place: OpenPlace) => boolean; isNarrow?: boolean } = {}) {
  return render(
    <HotkeyProvider>
      <PlusMenu items={items} thread={thread} open={open} canOpen={canOpen} isNarrow={isNarrow} className="icon-btn" />
    </HotkeyProvider>,
  );
}

const button = () => screen.getByRole('button', { name: 'Add a tab' });
const press = () => act(async () => { fireEvent.click(button()); });
const key = (name: string) => act(async () => { fireEvent.keyDown(document.activeElement!, { key: name }); });
const click = () => act(async () => { fireEvent.click(document.activeElement!); });
const place = (name: string) => within(screen.getByRole('group', { name: 'Open in' })).getByRole('menuitemradio', { name });

beforeEach(async () => {
  mocks.isMobile = false;
  run.mockClear();
  open.mockClear();
  await i18n.changeLanguage('en');
});

it('shows a heading and a row for every entry of the table', async () => {
  mount();
  await press();
  expect(within(screen.getByRole('menu', { name: 'Add a tab' })).getByText('Add a tab')).toBeInTheDocument();
  expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Side chat', 'Files', 'Storage', 'Git', 'Diff', 'Start a workflow', 'Terminal', 'Browser', 'Rename']);
});

it('chooses where with the arrows alone, stays open for it, and opens there', async () => {
  mount();
  await press();
  expect(screen.getByRole('menuitem', { name: 'Side chat' })).toHaveFocus();
  // Up from the first row goes to the last place, "Below"; one more to "Right".
  await key('ArrowUp');
  await key('ArrowUp');
  expect(place('Right')).toHaveFocus();
  await click();
  expect(place('Right')).toHaveAttribute('aria-checked', 'true');
  await key('Home');
  await click();
  expect(open).toHaveBeenCalledWith('new-chat', { threadId: 612 }, null, 'right');
  expect(screen.queryByRole('menu')).toBeNull();
  expect(button()).toHaveFocus();
});

it('closes with Escape back to the button, and starts from the current tab every time', async () => {
  mount();
  await press();
  await act(async () => { fireEvent.click(place('Below')); });
  await key('Escape');
  expect(screen.queryByRole('menu')).toBeNull();
  expect(button()).toHaveFocus();
  await press();
  expect(place('Current tab')).toHaveAttribute('aria-checked', 'true');
});

it('says why a place cannot be chosen', async () => {
  mount({ canOpen: (at) => at !== 'down' });
  await press();
  expect(place('Right')).toBeEnabled();
  expect(place('Below')).toBeDisabled();
  expect(place('Below')).toHaveAttribute('title', 'There is no room to split further');
});

it('offers neither side where the panes are shown as one', async () => {
  mount({ isNarrow: true });
  await press();
  for (const name of ['Right', 'Below']) {
    expect(place(name)).toBeDisabled();
    expect(place(name)).toHaveAttribute('title', 'The screen is too narrow to split');
  }
});

it('is a sheet with every row and no places on a narrow screen', async () => {
  mocks.isMobile = true;
  mount();
  await press();
  const sheet = screen.getByRole('dialog', { name: 'Add a tab' });
  expect(screen.queryByRole('group', { name: 'Open in' })).toBeNull();
  await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Rename' })); });
  expect(run).toHaveBeenCalledWith({ thread, open, place: 'here' });
  await press();
  await act(async () => { fireEvent.click(within(screen.getByRole('dialog', { name: 'Add a tab' })).getByRole('button', { name: 'Side chat' })); });
  expect(open).toHaveBeenCalledWith('new-chat', { threadId: 612 }, null, 'here');
});
