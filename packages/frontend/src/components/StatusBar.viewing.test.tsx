// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../i18n';
import { publishActiveTab } from './frame/next/mobile/activeTabStore';
import { StatusBar } from './StatusBar';

const terminal = vi.hoisted(() => ({ display: null as { serverName: string; label: string } | null }));

vi.mock('./search/GlobalSearch', () => ({ useOpenGlobalSearch: () => () => {} }));
vi.mock('../hooks/useWorkspaceTargets', () => ({ useWorkspaceTargets: () => ({ focusedTargetDisplay: terminal.display }) }));
vi.mock('../hooks/useSystemUpdate', () => ({ useSystemUpdate: () => ({ status: null, startUpdate: vi.fn(), checkNow: vi.fn() }) }));
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../hooks/useActivityDiagnostics', () => ({ useActivityDiagnostics: () => ({ rows: [], error: null }), DIAGNOSTICS_POLL_INTERVAL_MS: 1000 }));

const tab = (title: string | null) => ({ tabCount: 1, kind: null, watchedId: null, threadId: null, ownBack: false, title });

beforeEach(() => { terminal.display = { serverName: 'local', label: 'main:0' }; });
afterEach(() => { cleanup(); publishActiveTab(null); });

describe('the left of the bar under the screen', () => {
  it('names the terminal in focus where no tabs of the new screen speak', () => {
    render(<StatusBar servers={[]} />);
    expect(screen.getByText('❯_ main:0')).toBeInTheDocument();
  });

  it('names what is looked at in the new screen, whole on hover', () => {
    render(<StatusBar servers={[]} />);
    act(() => publishActiveTab(tab('A very long thread')));
    expect(screen.getByText('A very long thread')).toHaveAttribute('title', 'A very long thread');
    expect(screen.queryByText('❯_ main:0')).toBeNull();
  });
});
