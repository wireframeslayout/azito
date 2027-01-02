import { act, cleanup, render, screen } from '@testing-library/react';
import { useCallback, useRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { useFocusAfter } from './useFocusAfter';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function Work({ going, there }: { going: boolean; there: boolean }) {
  const ref = useRef<HTMLButtonElement>(null);
  useFocusAfter(going, useCallback(() => ref.current, []));
  return (
    <>
      <input aria-label="elsewhere" />
      {there && <button type="button" ref={ref}>home</button>}
    </>
  );
}
const later = () => act(async () => { await new Promise((resolve) => setTimeout(resolve)); });

it('waits for the place to be there', async () => {
  const view = render(<Work going there={false} />);
  view.rerender(<Work going={false} there={false} />);
  await later();
  view.rerender(<Work going={false} there />);
  await later();
  expect(screen.getByRole('button')).toHaveFocus();
});

it('leaves the focus where it was put meanwhile', async () => {
  const view = render(<Work going there={false} />);
  view.rerender(<Work going={false} there={false} />);
  screen.getByLabelText('elsewhere').focus();
  await later();
  screen.getByLabelText('elsewhere').blur();
  view.rerender(<Work going={false} there />);
  await later();
  expect(document.body).toHaveFocus();
});

it('gives up two seconds after the end', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
  const view = render(<Work going there={false} />);
  view.rerender(<Work going={false} there={false} />);
  await later();
  now.mockReturnValue(3001);
  view.rerender(<Work going={false} there />);
  await later();
  expect(document.body).toHaveFocus();
});
