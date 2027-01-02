// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { CountPill } from './CountPill';

afterEach(cleanup);

describe('CountPill', () => {
  it('draws nothing when nothing waits', () => {
    expect(render(<CountPill count={0} label="Waiting: 0" />).container).toBeEmptyDOMElement();
  });

  it('shows the number and says it in words', () => {
    const { container } = render(<CountPill count={128} label="Waiting: 128" className="extra" />);
    const pill = container.firstElementChild!;
    expect(pill).toHaveClass('count-pill', 'extra');
    expect(pill.querySelector('[aria-hidden="true"]')).toHaveTextContent('128');
    expect(pill.querySelector('.sr-only')).toHaveTextContent('Waiting: 128');
  });

  it('is the number alone where its words are said around it', () => {
    expect(render(<CountPill count={2} />).container.firstElementChild).toHaveTextContent(/^2$/);
  });
});
