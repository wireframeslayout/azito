// @vitest-environment jsdom
// The last guard: a drawing that lost some of its source says so, whatever made it lose it.
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import MarkdownRenderer from './MarkdownRenderer';

vi.mock('./literalMarkdown', () => ({ buildLiteralHtml: () => ({ html: '<p>shown</p>', source: 'shown lost', codes: [], tasks: [] }) }));

afterEach(cleanup);

it('tells where the drawing leaves some of the source out', () => {
  const told = vi.fn();
  render(<MarkdownRenderer content="shown lost" quoted onUnshown={told} />);
  expect(told).toHaveBeenLastCalledWith(true);
});
