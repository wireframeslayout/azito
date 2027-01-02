import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../i18n';
import i18n from 'i18next';
import { ConfirmProvider } from '../../hooks/useConfirm';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import { ToastProvider } from '../../hooks/useToast';
import type { PersistedTab } from '../../hooks/useTabPersistence';
import { FrameProvider, useFrame } from './FrameProvider';
import { FRAME_STORAGE_KEY, readFrameChoice } from './frameChoice';
import { getUnsavedWork, useReportUnsavedWork } from './unsavedWork';

const file: PersistedTab = { id: 'file:local:/a.ts', type: 'file', label: 'a.ts', dirty: true };
const form: PersistedTab = { id: 'task-form:new:1', type: 'task-form', label: 'New task' };
const clean: PersistedTab = { id: 'file:local:/b.ts', type: 'file', label: 'b.ts' };

function Reporter({ tabs }: { tabs: PersistedTab[] }) {
  useReportUnsavedWork(tabs);
  return null;
}

function Probe({ tabs }: { tabs: PersistedTab[] }) {
  const { frame, switchFrame } = useFrame();
  return (
    <>
      <output>{frame}</output>
      {frame === 'current' && <Reporter tabs={tabs} />}
      <button onClick={() => void switchFrame(frame === 'current' ? 'next' : 'current')}>switch</button>
    </>
  );
}

function mount(tabs: PersistedTab[] = []) {
  return render(
    <ToastProvider><HotkeyProvider><ConfirmProvider><FrameProvider><Probe tabs={tabs} /></FrameProvider></ConfirmProvider></HotkeyProvider></ToastProvider>,
  );
}
const press = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'switch' })); });
const shown = () => document.querySelector('output')!.textContent;

beforeEach(async () => { localStorage.clear(); await i18n.changeLanguage('en'); });
afterEach(() => { vi.restoreAllMocks(); });

describe('frame choice', () => {
  it('takes anything but a known value for the current screen', () => {
    for (const value of ['other', '{"broken', '']) {
      localStorage.setItem(FRAME_STORAGE_KEY, value);
      expect(readFrameChoice()).toBe('current');
    }
    localStorage.setItem(FRAME_STORAGE_KEY, 'next');
    expect(readFrameChoice()).toBe('next');
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    expect(readFrameChoice()).toBe('current');
  });

  // The app is loaded, another window changes the saved screen, and only then is the frame drawn for the first time
  // (a device token waits for `/api/auth/me` in between).
  it.each([['next', 'current', 'Send again'], ['current', 'next', 'Resend']])(
    'words the first draw by what it draws (saved %s at load, %s by then)', (atLoad, atDraw, words) => {
      localStorage.setItem(FRAME_STORAGE_KEY, atLoad);
      localStorage.setItem(FRAME_STORAGE_KEY, atDraw);
      const seen: string[] = [];
      function FirstWords() {
        seen.push(i18n.t('chat:unconfirmed.resend'));
        return null;
      }
      const view = render(
        <ToastProvider><HotkeyProvider><ConfirmProvider><FrameProvider><FirstWords /></FrameProvider></ConfirmProvider></HotkeyProvider></ToastProvider>,
      );
      expect(new Set(seen)).toEqual(new Set([words]));
      view.unmount();
      expect(i18n.t('chat:unconfirmed.resend')).toBe('Send again');
    },
  );

  it('does not follow another tab of the browser', async () => {
    mount();
    await act(async () => {
      localStorage.setItem(FRAME_STORAGE_KEY, 'next');
      window.dispatchEvent(new StorageEvent('storage', { key: FRAME_STORAGE_KEY, newValue: 'next' }));
    });
    expect(shown()).toBe('current');
  });
});

describe('switching', () => {
  it('asks nothing when there is nothing to lose, and keeps the choice', async () => {
    mount([clean]);
    await press();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(shown()).toBe('next');
    expect(localStorage.getItem(FRAME_STORAGE_KEY)).toBe('next');
    await press();
    expect(localStorage.getItem(FRAME_STORAGE_KEY)).toBe('current');
  });

  it('lays the words of the new screen over, and takes them off with it', async () => {
    mount();
    await press();
    expect(i18n.t('chat:unconfirmed.resend')).toBe('Resend');
    await press();
    expect(i18n.t('chat:unconfirmed.resend')).toBe('Send again');
  });

  it.each([['an edited file', file], ['an open form', form]])('names %s and changes nothing when cancelled', async (_, tab) => {
    mount([tab]);
    await press();
    expect(screen.getByRole('alertdialog')).toHaveTextContent(tab.label);
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Other half-typed input may be lost too');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
    expect(shown()).toBe('current');
    expect(localStorage.getItem(FRAME_STORAGE_KEY)).toBeNull();
  });

  it('asks once when pressed twice, then switches and forgets what the old frame reported', async () => {
    mount([file, form]);
    await press();
    await press();
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Discard and switch' })); });
    expect(shown()).toBe('next');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(getUnsavedWork()).toEqual([]);
  });

  it('switches for this display and says so when the browser cannot keep the choice', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    mount();
    await press();
    expect(shown()).toBe('next');
    expect(screen.getByRole('alert')).toHaveTextContent('lasts only until you reload');
  });
});
