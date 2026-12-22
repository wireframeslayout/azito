import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ContextMenu, { useContextMenu, type ContextMenuItem, type ContextMenuOptions } from './ContextMenu';

const originalMatchMedia = window.matchMedia;
afterEach(() => { window.matchMedia = originalMatchMedia; vi.restoreAllMocks(); });

function Harness({ items, options, onKeyDown }: { items: ContextMenuItem[]; options?: ContextMenuOptions; onKeyDown?: () => void }) {
  const { menu, show, hide } = useContextMenu();
  return <div onKeyDown={onKeyDown}>
    <button onContextMenu={(event) => show(event, items, options)}>target</button>
    <button>outside</button>
    {menu && <ContextMenu menu={menu} onClose={hide} />}
  </div>;
}
function open(items: ContextMenuItem[], options?: ContextMenuOptions, onKeyDown?: () => void) {
  render(<Harness items={items} options={options} onKeyDown={onKeyDown} />);
  const target = screen.getByRole('button', { name: 'target' });
  target.focus();
  fireEvent.contextMenu(target, { clientX: 20, clientY: 30 });
  return target;
}
const items = (): ContextMenuItem[] => [
  { label: 'open', onClick: vi.fn() },
  { label: 'off', disabled: true, onClick: vi.fn() },
  { label: '', separator: true, onClick: vi.fn() },
  { label: 'rename', shortcut: 'F2', onClick: vi.fn() },
  { label: 'delete', danger: true, onClick: vi.fn() },
];

describe('ContextMenu', () => {
  it('is a menu that focuses its first item and moves with the arrow keys, skipping disabled items', () => {
    open(items());
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(screen.getByRole('separator')).toBeInTheDocument();
    const item = (name: string) => screen.getByRole('menuitem', { name });
    expect(item('open')).toHaveFocus();
    const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
    press('ArrowDown'); expect(item('rename')).toHaveFocus();
    press('End'); expect(item('delete')).toHaveFocus();
    press('ArrowDown'); expect(item('open')).toHaveFocus();
    press('ArrowUp'); expect(item('delete')).toHaveFocus();
    press('Home'); expect(item('open')).toHaveFocus();
  });
  it.each(['Escape', 'Tab'])('closes on %s, returns the focus and keeps the key from the page behind', (key) => {
    const behind = vi.fn();
    const target = open(items(), undefined, behind);
    fireEvent.keyDown(document.activeElement!, { key });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(target).toHaveFocus();
    expect(behind).not.toHaveBeenCalled();
  });
  it('gives the focus back before an item acts, so a field the item opens keeps it', () => {
    function Rename() {
      const [editing, setEditing] = useState(false);
      return <><Harness items={[{ label: 'rename', onClick: () => { expect(screen.getByRole('button', { name: 'target' })).toHaveFocus(); setEditing(true); } }]} />{editing && <input autoFocus />}</>;
    }
    render(<Rename />);
    const target = screen.getByRole('button', { name: 'target' });
    target.focus(); fireEvent.contextMenu(target);
    fireEvent.click(screen.getByRole('menuitem', { name: 'rename' }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('textbox')).toHaveFocus();
  });
  it('closes on a press outside without moving the focus back', () => {
    const target = open(items());
    screen.getByRole('button', { name: 'outside' }).focus();
    fireEvent.mouseDown(screen.getByRole('button', { name: 'outside' }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(target).not.toHaveFocus();
  });
  it('leaves the focus alone on a touch device (the on-screen keyboard stays) and still closes on Escape', () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true });
    fireEvent.touchStart(document.body);
    const target = open(items());
    expect(target).toHaveFocus();
    fireEvent.keyDown(target, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
  });
  it.each([['Tab', 'open'], ['ArrowDown', 'open'], ['ArrowUp', 'delete']])('lets a keyboard into a menu opened by touch with %s', (key, name) => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true });
    const behind = vi.fn();
    fireEvent.touchStart(document.body);
    const target = open(items(), undefined, behind);
    fireEvent.keyDown(target, { key });
    expect(screen.getByRole('menuitem', { name })).toHaveFocus();
    expect(behind).not.toHaveBeenCalled();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(target).toHaveFocus();
  });
  it('focuses the first item on a touch device when a key opened it', () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true });
    fireEvent.touchStart(document.body);
    fireEvent.keyDown(document.body, { key: 'Enter' });
    open(items());
    expect(screen.getByRole('menuitem', { name: 'open' })).toHaveFocus();
  });
  it('shows a check on the selected item, the shortcut and the footer', () => {
    open([{ label: 'name', selected: true, onClick: vi.fn() }, { label: 'size', selected: false, shortcut: 'F2', onClick: vi.fn() }], { footer: 'a.txt · 4 B', label: 'sort' });
    expect(screen.getByRole('menu', { name: 'sort' })).toHaveTextContent('a.txt · 4 B');
    expect(screen.getByRole('menuitemradio', { name: 'name' })).toBeChecked();
    expect(screen.getByRole('menuitemradio', { name: 'size' })).not.toBeChecked();
    expect(screen.getByText('F2')).toBeInTheDocument();
  });
  it('moves back into the viewport by its measured size', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 200, height: 300 } as DOMRect);
    render(<Harness items={items()} />);
    fireEvent.contextMenu(screen.getByRole('button', { name: 'target' }), { clientX: window.innerWidth - 10, clientY: window.innerHeight - 10 });
    expect(screen.getByRole('menu')).toHaveStyle({ left: `${window.innerWidth - 208}px`, top: `${window.innerHeight - 308}px` });
  });
});
