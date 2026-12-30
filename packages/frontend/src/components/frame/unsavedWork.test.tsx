import { render } from '@testing-library/react';
import { useEffect } from 'react';
import { expect, it } from 'vitest';
import { getUnsavedWork, useReportUnsavedNames } from './unsavedWork';

it('never names nothing between two draws of a frame that has unsaved work', () => {
  const read: (readonly string[])[] = [];
  function Frame() {
    // A new list at every draw, as the tabs give one.
    useReportUnsavedNames(['memo.txt']);
    return null;
  }
  // Stands before the frame: its effect runs between the frame's clean-up and its new one.
  function Asker({ draw }: { draw: number }) {
    useEffect(() => { if (draw > 0) read.push(getUnsavedWork()); }, [draw]);
    return null;
  }
  const view = render(<><Asker draw={0} /><Frame /></>);
  view.rerender(<><Asker draw={1} /><Frame /></>);
  expect(read).toEqual([['memo.txt']]);
  view.unmount();
  expect(getUnsavedWork()).toEqual([]);
});
