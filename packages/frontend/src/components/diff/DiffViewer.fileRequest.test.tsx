// @vitest-environment jsdom
import { render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '../../i18n';
import { callApiAt } from '../../api/contractClient';
import DiffViewer from './DiffViewer';

vi.mock('../../api/contractClient', () => ({ callApiAt: vi.fn() }));

const scrolled = vi.fn();

beforeEach(() => {
  Object.assign(window, { matchMedia: () => ({ matches: false }) });
  Element.prototype.scrollIntoView = scrolled;
  vi.mocked(callApiAt).mockResolvedValue({
    baseBranch: 'HEAD', headBranch: 'x', truncated: false,
    files: [{ file: 'a.ts', status: 'M', additions: 1, deletions: 0, hunks: [], isBinary: false }],
  } as never);
});

describe('asking for the same file again', () => {
  it('goes to it again with a new request, and only then', async () => {
    const view = render(<DiffViewer serverName="local" path="/work" initialFile="a.ts" fileRequest={1} />);
    await waitFor(() => expect(scrolled).toHaveBeenCalledTimes(1));
    view.rerender(<DiffViewer serverName="local" path="/work" initialFile="a.ts" fileRequest={1} />);
    expect(callApiAt).toHaveBeenCalledTimes(1);
    view.rerender(<DiffViewer serverName="local" path="/work" initialFile="a.ts" fileRequest={2} />);
    await waitFor(() => expect(scrolled).toHaveBeenCalledTimes(2));
    expect(callApiAt).toHaveBeenCalledTimes(2);
  });
});
