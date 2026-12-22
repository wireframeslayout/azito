// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { hostPathFor } from '@azito/shared';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../../i18n';
import { ToastProvider } from '../../../hooks/useToast';
import type { FilesBackend } from '../backend/FilesBackend';
import { useFileTree } from '../useFileTree';
import { checkUpload, sendUpload, UploadRefused, type UploadCheck } from './uploadApi';
import { FileUploadProvider, useFileUploadView } from './FileUploadProvider';
import type { UploadOrigin } from './uploadItems';

vi.mock('./uploadApi', async (original) => ({ ...(await original<typeof import('./uploadApi')>()), checkUpload: vi.fn(), sendUpload: vi.fn(), createUploadFolder: vi.fn() }));

const pathApi = hostPathFor('linux');
const nothingThere: UploadCheck = { maxFileSize: 1000, conflicts: [], rejected: [] };
/** Which names each server's folders hold. */
let listings: Record<string, string[]>;
let view: ReturnType<typeof useFileUploadView>;
let tree: ReturnType<typeof useFileTree>;
const backends = new Map<string, FilesBackend>();

function backendOf(serverName: string): FilesBackend {
  let backend = backends.get(serverName);
  if (!backend) {
    backend = { source: `server:${serverName}`, list: async (dir: string) => (listings[`${serverName}:${dir}`] ?? []).map((name) => ({ name, type: 'file' as const, path: `${dir}/${name}` })) } as unknown as FilesBackend;
    backends.set(serverName, backend);
  }
  return backend;
}

function Panel({ serverName, rootPath }: { serverName: string; rootPath: string }) {
  tree = useFileTree(backendOf(serverName), rootPath);
  view = useFileUploadView({ serverName, rootPath }, tree);
  return <ul>{tree.tree.map((node) => <li key={node.path}>{node.path}</li>)}</ul>;
}

/** `panel: null` is a sidebar that shows something else. */
const app = (panel: { serverName: string; rootPath: string } | null) => (
  <ToastProvider><FileUploadProvider><Holder panel={panel} /></FileUploadProvider></ToastProvider>
);
function Holder({ panel }: { panel: { serverName: string; rootPath: string } | null }) {
  return panel ? <Panel {...panel} /> : <p>search</p>;
}

const origin = (serverName: string, rootPath: string): UploadOrigin => ({ serverName, projectId: 1, rootPath, destination: rootPath, pathApi });
const item = (name: string) => ({ type: 'file' as const, path: name, file: new File(['x'], name) });
/** A send that ends when the test says so. */
function heldSend() {
  let finish!: () => void;
  let fail!: (error: unknown) => void;
  vi.mocked(sendUpload).mockImplementationOnce((_place, what, { signal }) => new Promise((resolve, reject) => {
    finish = () => resolve({ name: what.path });
    fail = reject;
    signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
  }));
  return { finish: () => finish(), fail: (error: unknown) => fail(error) };
}
const start = async (items: ReturnType<typeof item>[], from = origin('a', '/w')) => {
  await act(async () => { void view.upload(async () => items, from); });
};

beforeAll(async () => { await i18n.changeLanguage('ja'); });
beforeEach(() => {
  listings = {};
  vi.mocked(checkUpload).mockReset().mockResolvedValue(nothingThere);
  vi.mocked(sendUpload).mockReset();
});
afterEach(cleanup);

describe('uploads above the file panel', () => {
  it.each([
    ['another worktree', { serverName: 'a', rootPath: '/w2' }],
    ['another server with the same path', { serverName: 'b', rootPath: '/w' }],
  ])('never puts the files of where it started into %s', async (_label, other) => {
    listings[`${other.serverName}:${other.rootPath}`] = ['theirs'];
    const ui = render(app({ serverName: 'a', rootPath: '/w' }));
    const send = heldSend();
    await start([item('mine')]);
    ui.rerender(app(other));
    await screen.findByText(`${other.rootPath}/theirs`);
    listings['a:/w'] = ['mine'];
    await act(async () => send.finish());
    await waitFor(() => expect(view.batch).toBeNull());
    expect(screen.queryByText('/w/mine')).toBeNull();
    expect(screen.getByText(`${other.rootPath}/theirs`)).toBeTruthy();
    expect([view.pending.size, view.sent.size]).toEqual([0, 0]);
  });

  it('shows the arrived file in the tree it was started in', async () => {
    render(app({ serverName: 'a', rootPath: '/w' }));
    const send = heldSend();
    await start([item('mine')]);
    expect([...view.pending.keys()]).toEqual(['/w/mine']);
    listings['a:/w'] = ['mine'];
    await act(async () => send.finish());
    await screen.findByText('/w/mine');
    expect([...view.sent]).toEqual(['/w/mine']);
  });

  it('sends again to where it was going, whatever is shown now', async () => {
    const ui = render(app({ serverName: 'a', rootPath: '/w' }));
    vi.mocked(sendUpload).mockRejectedValueOnce(new UploadRefused('permission', 'no'));
    await start([item('mine')]);
    await waitFor(() => expect(view.failures).toHaveLength(1));
    ui.rerender(app({ serverName: 'b', rootPath: '/w' }));
    vi.mocked(sendUpload).mockResolvedValue({ name: 'mine' });
    await act(async () => { await view.retry(view.failures); });
    expect(vi.mocked(sendUpload).mock.calls.at(-1)![0]).toMatchObject({ serverName: 'a', destination: '/w' });
    expect(vi.mocked(checkUpload).mock.calls.at(-1)![0]).toMatchObject({ serverName: 'a' });
    expect(view.failures).toEqual([]);
  });

  it('keeps the upload and its failure while the panel shows something else, and says so', async () => {
    const panel = { serverName: 'a', rootPath: '/w' };
    const ui = render(app(panel));
    const send = heldSend();
    await start([item('mine')]);
    ui.rerender(app(null));
    await act(async () => send.fail(new UploadRefused('no_space', 'full')));
    expect(await screen.findByText(/1 件を送れませんでした。理由はファイルの欄にあります/)).toBeTruthy();
    ui.rerender(app(panel));
    expect(view.failures.map((failure) => failure.reason.code)).toEqual(['no_space']);
  });

  it('keeps a question for the panel to come back to', async () => {
    const panel = { serverName: 'a', rootPath: '/w' };
    const ui = render(app(panel));
    let answer!: (check: UploadCheck) => void;
    vi.mocked(checkUpload).mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await start([item('mine')]);
    ui.rerender(app(null));
    await act(async () => answer({ ...nothingThere, conflicts: [{ path: 'mine', kind: 'file', size: 1, mtimeMs: 1, sha256: 'a'.repeat(64) }] }));
    expect(await screen.findByText(/返事を待っています/)).toBeTruthy();
    expect(sendUpload).not.toHaveBeenCalled();
    ui.rerender(app(panel));
    expect(view.question?.items.map((entry) => entry.path)).toEqual(['mine']);
    vi.mocked(sendUpload).mockResolvedValue({ name: 'mine' });
    await act(async () => view.question!.answer('overwrite'));
    await waitFor(() => expect(view.batch).toBeNull());
    expect(vi.mocked(sendUpload).mock.calls[0][1]).toMatchObject({ conflict: 'overwrite' });
  });

  it('cuts the file being sent and leaves the rest unsent', async () => {
    render(app({ serverName: 'a', rootPath: '/w' }));
    heldSend();
    await start([item('one'), item('two')]);
    await act(async () => view.cancel());
    await waitFor(() => expect(view.batch).toBeNull());
    expect(view.failures.map((failure) => [failure.item.path, failure.reason.code])).toEqual([['one', 'cancelled'], ['two', 'cancelled']]);
    expect(sendUpload).toHaveBeenCalledTimes(1);
  });

  it('sends nothing when the question is closed, and keeps earlier failures', async () => {
    render(app({ serverName: 'a', rootPath: '/w' }));
    vi.mocked(sendUpload).mockRejectedValueOnce(new UploadRefused('permission', 'no'));
    await start([item('mine')]);
    await waitFor(() => expect(view.failures).toHaveLength(1));
    vi.mocked(checkUpload).mockResolvedValue({ ...nothingThere, conflicts: [{ path: 'mine', kind: 'file', unverifiable: 'too_large' }] });
    await start([item('mine')]);
    await act(async () => view.question!.answer(null));
    await waitFor(() => expect(view.batch).toBeNull());
    expect(view.failures).toHaveLength(1);
    expect(sendUpload).toHaveBeenCalledTimes(1);
  });

  it('refuses to overwrite a file whose content could not be checked', async () => {
    render(app({ serverName: 'a', rootPath: '/w' }));
    vi.mocked(checkUpload).mockResolvedValue({ ...nothingThere, conflicts: [{ path: 'mine', kind: 'file', unverifiable: 'too_large' }] });
    await start([item('mine')]);
    await act(async () => view.question!.answer('overwrite'));
    await waitFor(() => expect(view.batch).toBeNull());
    expect(view.failures.map((failure) => failure.reason.code)).toEqual(['unverifiable_too_large']);
    expect(sendUpload).not.toHaveBeenCalled();
  });
});
