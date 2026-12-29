// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Profiler, useRef, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import MediaBlocks from './MediaBlocks';
import { MediaScopeContext } from './mediaScope';
import { MediaLightboxProvider } from './mediaLightbox';
import type { MediaBlock } from './transcriptTypes';

const { callApiWithStatus } = vi.hoisted(() => ({ callApiWithStatus: vi.fn() }));
vi.mock('../../api/contractClient', () => ({ callApiWithStatus }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string, options?: Record<string, unknown>) => (options ? `${key} ${JSON.stringify(options)}` : key) }),
}));

const image = (n: number, more: Partial<MediaBlock> = {}): MediaBlock => (
  { kind: 'media', mediaId: `m${n}`, name: `shot-${n}.png`, mediaType: 'image/png', size: 2048, state: 'ready', ...more }
);

function MediaSurface({ children, isVisible = true }: { children: ReactNode; isVisible?: boolean }) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  return (
    <MediaLightboxProvider isVisible={isVisible} surfaceRef={surfaceRef}>
      <div ref={surfaceRef}>{children}</div>
    </MediaLightboxProvider>
  );
}

function MediaHarness({ children, isVisible = true }: { children: ReactNode; isVisible?: boolean }) {
  return <HotkeyProvider><MediaScopeContext value={{ scope: 'session', id: 3 }}><MediaSurface isVisible={isVisible}>{children}</MediaSurface></MediaScopeContext></HotkeyProvider>;
}

const show = (blocks: MediaBlock[]) => render(<MediaHarness><MediaBlocks blocks={blocks} /></MediaHarness>);

beforeEach(() => {
  callApiWithStatus.mockResolvedValue({ status: 200, body: { url: '/api/media/token' } });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('bytes')));
  // Everything is in view.
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private readonly callback: (entries: { isIntersecting: boolean }[]) => void) {}
    observe() { this.callback([{ isIntersecting: true }]); }
    disconnect() {}
  });
  URL.createObjectURL = vi.fn(() => 'blob:picture');
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  callApiWithStatus.mockReset();
});

describe('MediaBlocks', () => {
  it('shows two thumbnails and how many more there are, and asks only for what it shows', async () => {
    show([image(1), image(2), image(3), image(4)]);
    await waitFor(() => expect(screen.getAllByRole('img')).toHaveLength(2));
    expect(screen.getByText('+2')).toBeTruthy();
    expect(callApiWithStatus.mock.calls.map(([, input]) => input.query.mediaId)).toEqual(['m1', 'm2']);
  });

  it('opens a picture, steps to the next with the keyboard and stops at the end', async () => {
    show([image(1), image(2)]);
    fireEvent.click(screen.getByRole('button', { name: /media\.open .*shot-1/ }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('1 / 2');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /media\.previous/ }).disabled).toBe(true);
    fireEvent.keyDown(screen.getByText('1 / 2'), { key: 'ArrowRight' });
    expect(dialog.textContent).toContain('2 / 2');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /media\.next/ }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'media.close' }));
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-media-image-key', 'm1:0'));
  });

  it('matches a terminal echo to its recorded utterance by media ID and image position', async () => {
    const pending = <MediaBlocks blocks={[image(1), image(2), image(3)]} imageKeys={['local:0', 'local:1', 'local:2']} role="pending" />;
    const view = render(<MediaHarness>{pending}</MediaHarness>);
    await waitFor(() => expect(screen.getByRole('img', { name: 'shot-1.png' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /media\.open .*shot-1/ }));
    fireEvent.keyDown(screen.getByText('1 / 3'), { key: 'ArrowRight' });
    fireEvent.keyDown(screen.getByText('2 / 3'), { key: 'ArrowRight' });
    expect(screen.getByRole('dialog').querySelector('h2')).toHaveTextContent('shot-3.png');

    // The return tile is still the first image, while the selected image is the third.
    view.rerender(<MediaHarness><MediaBlocks
      blocks={[image(1), image(2), image(3)]}
      imageKeys={['recorded:0', 'recorded:1', 'recorded:2']}
      imageAliases={['local:0', 'local:1', 'local:2']}
      role="recorded"
    /></MediaHarness>);
    await waitFor(() => expect(screen.getByRole('dialog').querySelector('h2')).toHaveTextContent('shot-3.png'));
    fireEvent.click(screen.getByRole('button', { name: 'media.close' }));
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-media-image-key', 'recorded:0'));
  });

  it('keeps focus on the matching recorded tile when a focused pending tile is replaced', async () => {
    const view = render(<MediaHarness><MediaBlocks key="pending" blocks={[image(1), image(1)]} imageKeys={['local:0', 'local:1']} role="pending" /></MediaHarness>);
    const pending = screen.getAllByRole('button', { name: /media\.open/ });
    pending[1].focus();
    view.rerender(<MediaHarness><MediaBlocks key="recorded"
      blocks={[image(1), image(2)]}
      imageKeys={['recorded:0', 'recorded:1']}
      imageAliases={['local:0', 'local:1']}
      role="recorded"
    /></MediaHarness>);
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-media-image-key', 'recorded:1'));
  });

  it("keeps focus when a chat's tile being sent is replaced long after its lightbox closed", async () => {
    const view = render(<MediaHarness><MediaBlocks key="sending" blocks={[image(1)]} imageKeys={['local:0']} role="other" /></MediaHarness>);
    fireEvent.click(screen.getByRole('button', { name: /media\.open/ }));
    fireEvent.click(screen.getByRole('button', { name: 'media.close' }));
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-media-image-key', 'local:0'));
    await new Promise((resolve) => setTimeout(resolve, 1100));
    view.rerender(<MediaHarness><MediaBlocks key="recorded" blocks={[image(1)]} imageKeys={['recorded:0']} imageAliases={['local:0']} role="recorded" /></MediaHarness>);
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-media-image-key', 'recorded:0'));
  });

  it('keeps focus when a queued tile becomes the one being sent', async () => {
    const view = render(<MediaHarness><MediaBlocks key="queued" blocks={[image(1)]} imageKeys={['local:0']} role="other" /></MediaHarness>);
    screen.getByRole('button', { name: /media\.open/ }).focus();
    view.rerender(<MediaHarness><MediaBlocks key="sending" blocks={[image(1)]} imageKeys={['local:0']} role="other" /></MediaHarness>);
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-media-image-key', 'local:0'));
  });

  it('does not bring focus back to a tile the person left right after the lightbox closed', async () => {
    const view = render(<MediaHarness><MediaBlocks key="sending" blocks={[image(1)]} imageKeys={['local:0']} role="other" /></MediaHarness>);
    fireEvent.click(screen.getByRole('button', { name: /media\.open/ }));
    fireEvent.click(screen.getByRole('button', { name: 'media.close' }));
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-media-image-key', 'local:0'));
    (document.activeElement as HTMLElement).blur();
    view.rerender(<MediaHarness><MediaBlocks key="recorded" blocks={[image(1)]} imageKeys={['recorded:0']} imageAliases={['local:0']} role="recorded" /></MediaHarness>);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).toBe(document.body);
  });

  it('does not take focus from another control when a pending tile is replaced', async () => {
    const view = render(<MediaHarness><button type="button">other</button><MediaBlocks key="pending" blocks={[image(1)]} imageKeys={['local:0']} role="pending" /></MediaHarness>);
    screen.getByRole('button', { name: /media\.open/ }).focus();
    screen.getByRole('button', { name: 'other' }).focus();
    view.rerender(<MediaHarness><button type="button">other</button><MediaBlocks key="recorded"
      blocks={[image(1)]} imageKeys={['recorded:0']} imageAliases={['local:0']} role="recorded"
    /></MediaHarness>);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'other' }));
  });

  it('does not move focus into an inert transcript surface', async () => {
    const view = render(<MediaHarness><MediaBlocks key="pending" blocks={[image(1)]} imageKeys={['local:0']} role="pending" /></MediaHarness>);
    screen.getByRole('button', { name: /media\.open/ }).focus();
    view.rerender(<MediaHarness><div inert><MediaBlocks key="recorded"
      blocks={[image(1)]} imageKeys={['recorded:0']} imageAliases={['local:0']} role="recorded"
    /></div></MediaHarness>);
    expect(document.activeElement).toBe(document.body);
  });

  it('does not restore focus when no matching recorded tile arrives', async () => {
    const view = render(<MediaHarness><MediaBlocks key="pending" blocks={[image(1)]} imageKeys={['local:0']} role="pending" /></MediaHarness>);
    screen.getByRole('button', { name: /media\.open/ }).focus();
    view.rerender(<MediaHarness><span>loading record</span></MediaHarness>);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    view.rerender(<MediaHarness><MediaBlocks key="recorded" blocks={[image(1)]} imageKeys={['recorded:0']} imageAliases={['local:0']} role="recorded" /></MediaHarness>);
    expect(document.activeElement).toBe(document.body);
  });

  it('resolves a lightbox return target to the current tile when it changes during close', async () => {
    const view = render(<MediaHarness><MediaBlocks key="pending" blocks={[image(1)]} imageKeys={['local:0']} role="pending" /></MediaHarness>);
    await waitFor(() => expect(screen.getByRole('button', { name: /media\.open/ })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /media\.open/ }));
    fireEvent.click(screen.getByRole('button', { name: 'media.close' }));
    view.rerender(<MediaHarness><MediaBlocks key="recorded"
      blocks={[image(1)]} imageKeys={['recorded:0']} imageAliases={['local:0']} role="recorded"
    /></MediaHarness>);
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-media-image-key', 'recorded:0'));
  });

  it('resolves a lightbox return target by key when the image ID changes', async () => {
    const view = render(<MediaHarness><MediaBlocks key="pending" blocks={[image(1)]} imageKeys={['message:0']} role="pending" /></MediaHarness>);
    await waitFor(() => expect(screen.getByRole('button', { name: /media\.open/ })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /media\.open/ }));
    fireEvent.click(screen.getByRole('button', { name: 'media.close' }));
    view.rerender(<MediaHarness><MediaBlocks key="recorded" blocks={[image(2)]} imageKeys={['message:0']} role="recorded" /></MediaHarness>);
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-media-image-key', 'message:0'));
  });

  it('returns focus to the owning conversation when another tab has the same image key', async () => {
    render(
      <HotkeyProvider>
        <MediaScopeContext value={{ scope: 'session', id: 3 }}>
          <MediaSurface><MediaBlocks blocks={[image(1)]} imageKeys={['same-message:0']} /></MediaSurface>
          <MediaSurface><MediaBlocks blocks={[image(2)]} imageKeys={['same-message:0']} /></MediaSurface>
        </MediaScopeContext>
      </HotkeyProvider>,
    );
    const tiles = screen.getAllByRole('button', { name: /media\.open/ });
    await waitFor(() => expect(tiles).toHaveLength(2));
    fireEvent.click(tiles[1]);
    fireEvent.click(screen.getByRole('button', { name: 'media.close' }));
    await waitFor(() => expect(document.activeElement).toBe(tiles[1]));
  });

  it('closes the image when its message disappears or its conversation becomes hidden', async () => {
    const view = render(<MediaHarness><MediaBlocks blocks={[image(1)]} imageKeys={['message:0']} /></MediaHarness>);
    await waitFor(() => expect(screen.getByRole('img', { name: 'shot-1.png' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /media\.open .*shot-1/ }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    view.rerender(<MediaHarness><MediaBlocks blocks={[image(2)]} imageKeys={['other-message:0']} /></MediaHarness>);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: /media\.open .*shot-2/ }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    view.rerender(<MediaHarness isVisible={false}><MediaBlocks blocks={[image(2)]} imageKeys={['other-message:0']} /></MediaHarness>);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('reads an inherited picture in the scope where its tile was opened', async () => {
    render(
      <HotkeyProvider>
        <MediaScopeContext value={{ scope: 'session', id: 3 }}>
          <MediaSurface>
            <MediaScopeContext value={{ scope: 'window', id: 8 }}>
              <MediaBlocks blocks={[image(1)]} imageKeys={['inherited:0']} />
            </MediaScopeContext>
          </MediaSurface>
        </MediaScopeContext>
      </HotkeyProvider>,
    );
    await waitFor(() => expect(screen.getByRole('img', { name: 'shot-1.png' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /media\.open/ }));
    await waitFor(() => expect(callApiWithStatus.mock.calls.some(([route, input]) => route === 'GET /api/windows/:id/media-url' && input.params.id === '8')).toBe(true));
  });

  it('does not redraw every image tile when the lightbox opens or closes', async () => {
    const commits: string[] = [];
    render(<MediaHarness><Profiler id="images" onRender={(id, phase) => commits.push(`${id}:${phase}`)}><MediaBlocks blocks={[image(1), image(2)]} imageKeys={['message:0', 'message:1']} /></Profiler></MediaHarness>);
    await waitFor(() => expect(screen.getAllByRole('img')).toHaveLength(2));
    commits.length = 0;
    fireEvent.click(screen.getByRole('button', { name: /media\.open .*shot-1/ }));
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());
    expect(commits).toEqual([]);
  });

  it('does not transfer an open image to another utterance that reuses its mediaId', async () => {
    const view = render(<MediaHarness><MediaBlocks blocks={[image(1)]} imageKeys={['first-utterance:0']} role="pending" /></MediaHarness>);
    await waitFor(() => expect(screen.getByRole('img', { name: 'shot-1.png' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /media\.open/ }));
    view.rerender(<MediaHarness><MediaBlocks blocks={[image(1)]} imageKeys={['second-utterance:0']} role="pending" /></MediaHarness>);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('returns focus to a usable chat field when the opener disappears while the lightbox is open', async () => {
    const view = render(<MediaHarness><input type="file" /><textarea aria-label="message" /><MediaBlocks blocks={[image(1)]} imageKeys={['message:0']} /></MediaHarness>);
    await waitFor(() => expect(screen.getByRole('img', { name: 'shot-1.png' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /media\.open/ }));
    view.rerender(<MediaHarness><input type="file" /><textarea aria-label="message" /></MediaHarness>);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'message' })));
  });

  it('says why a picture that is gone cannot be shown, without asking for it', () => {
    show([image(1, { state: 'expired', size: null })]);
    expect(screen.getByRole('status').textContent).toContain('media.failure.media_gone');
    expect(callApiWithStatus).not.toHaveBeenCalled();
  });

  it('leads to the other pictures when a tile cannot show its own', async () => {
    show([image(1, { state: 'expired' }), image(2, { state: 'unreadable' }), image(3), image(4)]);
    expect(screen.getByText('media.failure.unreadable')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /media\.openRest .*2/ }));
    expect(screen.getByRole('dialog').textContent).toContain('3 / 4');
    await waitFor(() => expect(screen.getByRole('img', { name: 'shot-3.png' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'media.close' }));
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-media-image-key', 'm2:1'));
  });

  it('says so, with another try, for bytes that cannot be drawn: on the tile and enlarged', async () => {
    show([image(1), image(2)]);
    await waitFor(() => expect(screen.getAllByRole('img')).toHaveLength(2));
    fireEvent.click(screen.getByRole('button', { name: /media\.open .*shot-2/ }));
    await waitFor(() => expect(screen.getAllByRole('img', { name: 'shot-2.png' })).toHaveLength(2));
    for (const picture of screen.getAllByRole('img', { name: 'shot-2.png' })) fireEvent.error(picture);
    expect(screen.getAllByText('media.failure.failed')).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'media.retry' })).toHaveLength(2);
  });

  it('gives a reason and another try when the hub refuses', async () => {
    callApiWithStatus.mockResolvedValue({ status: 501, body: { error: 'agent_outdated' } });
    show([image(1)]);
    await waitFor(() => expect(screen.getByText('media.failure.agent_outdated')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'media.retry' }));
    await waitFor(() => expect(callApiWithStatus).toHaveBeenCalledTimes(2));
  });

  it('saves a file again, from bytes read again', async () => {
    let made = 0;
    URL.createObjectURL = vi.fn(() => `blob:${++made}`);
    const saved: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved.push(this.href); });
    show([image(1, { name: 'data.zip', mediaType: 'application/octet-stream' })]);
    const chip = screen.getByRole('button', { name: /media\.saveFile .*data\.zip/ });
    fireEvent.click(chip);
    await waitFor(() => expect(saved).toEqual(['blob:1']));
    fireEvent.click(chip);
    await waitFor(() => expect(saved).toEqual(['blob:1', 'blob:2']));
    click.mockRestore();
  });

  it('keeps the keys working when a step disables the button that was pressed', () => {
    show([image(1), image(2)]);
    fireEvent.click(screen.getByRole('button', { name: /media\.open .*shot-1/ }));
    const next = screen.getByRole<HTMLButtonElement>('button', { name: /media\.next/ });
    next.focus();
    fireEvent.click(next);
    const focused = document.activeElement as HTMLElement;
    expect(screen.getByRole('dialog').contains(focused)).toBe(true);
    expect((focused as HTMLButtonElement).disabled ?? false).toBe(false);
    fireEvent.keyDown(focused, { key: 'ArrowLeft' });
    expect(screen.getByRole('dialog').textContent).toContain('1 / 2');
  });

  it('shows another file as a chip: a preview where one can read it, saving otherwise', () => {
    show([
      image(1, { name: 'notes.txt', mediaType: 'application/octet-stream' }),
      image(2, { name: 'page.svg', mediaType: 'image/svg+xml', state: 'unsupported' }),
    ]);
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.getByRole('button', { name: /media\.openFile .*notes\.txt/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /media\.saveFile .*page\.svg/ })).toBeTruthy();
    expect(callApiWithStatus).not.toHaveBeenCalled();
  });
});
