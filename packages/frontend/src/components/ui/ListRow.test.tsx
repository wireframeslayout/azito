// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ListRow } from './ListRow';

vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));

it('puts the actions of a row that can be pressed beside its button, not inside it', () => {
  const open = vi.fn();
  const restore = vi.fn();
  const { container } = render(<ul><ListRow title="row" onClick={open} rightActions={<button type="button" onClick={restore}>act</button>} /></ul>);
  expect(container.querySelector('button button')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'act' }));
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('row'));
  expect(open).toHaveBeenCalledTimes(1);
  expect(restore).toHaveBeenCalledTimes(1);
});
