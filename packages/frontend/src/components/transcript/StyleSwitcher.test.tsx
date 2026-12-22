import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import { StyleSwitcher } from './StyleSwitcher';
import { TRANSCRIPT_STYLES } from './transcriptStyle';

const device = vi.hoisted(() => ({ mobile: false }));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => device.mobile }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
beforeEach(() => { device.mobile = false; vi.stubGlobal('innerHeight', 800); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const other = TRANSCRIPT_STYLES[1];
function open(top: number) {
  const onChange = vi.fn();
  render(<HotkeyProvider><StyleSwitcher value={TRANSCRIPT_STYLES[0]} onChange={onChange} compact /></HotkeyProvider>);
  const button = screen.getByRole('button', { name: 'styleSwitcher.ariaLabel' });
  vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({ top, bottom: top + 38, right: 300, left: 260 } as DOMRect);
  fireEvent.click(button);
  return onChange;
}
it('opens below the button when there is room', () => {
  open(100);
  expect(screen.getByRole('listbox').style.top).toBe('142px');
});
it('opens above the button at the bottom of the screen', () => {
  open(750);
  const list = screen.getByRole('listbox');
  expect(list.style.bottom).toBe('54px');
  expect(list.style.top).toBe('');
});
it('uses a sheet on a phone', () => {
  device.mobile = true;
  const onChange = open(750);
  expect(screen.queryByRole('listbox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: `styleSwitcher.option.${other}` }));
  expect(onChange).toHaveBeenCalledWith(other);
});
