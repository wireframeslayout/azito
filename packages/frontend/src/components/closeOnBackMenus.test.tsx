// The menus that are neither a sheet nor a dialog say they are open too, so that "back" can close them.
import { render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { watchClosables, type Closable } from '../lib/closeOnBack';
import ContextMenu from './ContextMenu';
import { HistoryPopover } from './transcript/HistoryPopover';

it.each([
  ['a menu at a button', (onClose: () => void) => <ContextMenu menu={{ x: 0, y: 0, items: [{ label: 'one', onClick: () => {} }] }} onClose={onClose} />],
  ['the history of what was sent', (onClose: () => void) => <HistoryPopover entries={['one']} onSelect={() => {}} onClose={onClose} />],
])('closes %s when told to by "back"', (_name, draw) => {
  const opened: Closable[] = [];
  const closed = vi.fn();
  const stop = watchClosables({ opened: (item) => opened.push(item), closed });
  const onClose = vi.fn();
  const view = render(draw(onClose));
  expect(opened).toHaveLength(1);
  opened[0].close();
  expect(onClose).toHaveBeenCalled();
  view.unmount();
  expect(closed).toHaveBeenCalledWith(opened[0]);
  stop();
});
