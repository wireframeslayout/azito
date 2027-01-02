// @vitest-environment jsdom
import { formatMuxRef, muxRefFromTmuxTarget } from '@azito/shared';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../../../i18n';
import WindowsSection from './WindowsSection';

const mocks = vi.hoisted(() => ({ frame: 'next', lookProjectId: undefined as number | undefined }));

vi.mock('../../frame/FrameProvider', () => ({ useFrame: () => ({ frame: mocks.frame }) }));
vi.mock('../../../hooks/useTerminalLook', () => ({
  ProjectTerminalLook: ({ projectId, children }: { projectId?: number; children: React.ReactNode }) => { mocks.lookProjectId = projectId; return children; },
}));
vi.mock('../../TerminalContainer', () => ({ TerminalContainer: () => null }));
vi.mock('../../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../../hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../../../hooks/useMisaoInstallOffer', () => ({ useMisaoInstallOffer: () => (_server: string, run: () => unknown) => run() }));

const sessions = [{ name: 's', kind: 'tmux', windows: [
  { windowId: 7, ref: formatMuxRef(muxRefFromTmuxTarget('s:1')), name: 'w', panes: [{ ordinal: 1, index: 1, title: 'sh', command: 'bash', active: true }] },
] }];
const row = { id: 7, serverName: 'local', tmuxTarget: 's:w' };

function mount(window: { projectId?: number; taskId?: number }) {
  mocks.lookProjectId = undefined;
  render(
    <WindowsSection server={{ name: 'local', type: 'local' } as never} sessions={sessions as never} refresh={vi.fn()}
      windowById={new Map([[7, { ...row, ...window }]])} taskById={new Map([[12, { projectId: 5 }]])} />,
  );
  return mocks.lookProjectId;
}

afterEach(() => {
  cleanup();
  mocks.frame = 'next';
});

describe('the colors of the terminal on the page of a server', () => {
  it('are those of the project of the window, or of its task', () => {
    expect(mount({ projectId: 3 })).toBe(3);
    cleanup();
    expect(mount({ taskId: 12 })).toBe(5);
  });

  it('are the screen\'s for a window of no project', () => {
    expect(mount({})).toBeUndefined();
  });

  it('are not changed on the current screen', () => {
    mocks.frame = 'current';
    expect(mount({ projectId: 3 })).toBeUndefined();
  });
});
