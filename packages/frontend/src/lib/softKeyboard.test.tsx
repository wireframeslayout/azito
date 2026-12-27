import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { followSoftKeyboard, heightAboveKeyboard, isKeyboardOpen, subscribeToKeyboard } from './softKeyboard';

describe('heightAboveKeyboard', () => {
  it('is what is left above the keyboard, and nothing without one', () => {
    expect(heightAboveKeyboard({ pageHeight: 714, visualHeight: 376, scale: 1 })).toBe(376);
    expect(heightAboveKeyboard({ pageHeight: 714, visualHeight: 714, scale: 1 })).toBeNull();
    // Safari's own bar.
    expect(heightAboveKeyboard({ pageHeight: 714, visualHeight: 660, scale: 1 })).toBeNull();
  });
  it('does not take pinching for a keyboard', () => {
    expect(heightAboveKeyboard({ pageHeight: 714, visualHeight: 357, scale: 2 })).toBeNull();
    expect(heightAboveKeyboard({ pageHeight: 714, visualHeight: 188, scale: 2 })).toBe(376);
  });
});

// The numbers are those of Safari on iOS 27.2 (iPhone 17).
describe('followSoftKeyboard', () => {
  let viewport: EventTarget & { height: number; scale: number };
  let stop: () => void;
  const page = document.documentElement;
  const show = (height: number, scrollY: number) => {
    viewport.height = height;
    Object.assign(window, { scrollY, innerHeight: scrollY ? height : 714 });
    viewport.dispatchEvent(new Event('resize'));
  };
  beforeEach(() => {
    viewport = Object.assign(new EventTarget(), { height: 714, scale: 1 });
    vi.stubGlobal('visualViewport', viewport);
    vi.stubGlobal('scrollTo', vi.fn());
    vi.stubGlobal('scrollY', 0);
    vi.stubGlobal('innerHeight', 714);
    vi.spyOn(page, 'getBoundingClientRect').mockReturnValue({ height: 714 } as DOMRect);
    stop = followSoftKeyboard();
  });
  afterEach(() => { stop(); vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.replaceChildren(); });

  it('makes the app as tall as what is seen, and gives the height back', () => {
    const told = vi.fn();
    const unsubscribe = subscribeToKeyboard(told);
    show(376, 0);
    expect(page.style.getPropertyValue('--app-height')).toBe('376px');
    expect(isKeyboardOpen()).toBe(true);
    show(714, 0);
    expect(page.style.getPropertyValue('--app-height')).toBe('');
    expect(isKeyboardOpen()).toBe(false);
    expect(told).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it('knows the keyboard when iOS has moved the page, which makes innerHeight as small, and moves it back', () => {
    show(376, 338);
    expect(isKeyboardOpen()).toBe(true);
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it('does not squeeze the app into what a keyboard leaves on a phone on its side', () => {
    vi.spyOn(page, 'getBoundingClientRect').mockReturnValue({ height: 292 } as DOMRect);
    show(8, 100);
    expect(isKeyboardOpen()).toBe(true);
    expect(page.style.getPropertyValue('--app-height')).toBe('');
    expect(window.scrollTo).not.toHaveBeenCalled();
  });

  it('leaves the page where it is when the field would be behind the keyboard', () => {
    const field = document.body.appendChild(document.createElement('input'));
    vi.spyOn(field, 'getBoundingClientRect').mockReturnValue({ bottom: 300 } as DOMRect);
    field.focus();
    show(376, 338);
    expect(window.scrollTo).not.toHaveBeenCalled();
  });

  it('brings a field of a scrolling form back into view, and then the page back', () => {
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => { run(0); return 0; });
    const field = document.body.appendChild(document.createElement('input'));
    let bottom = 256;
    vi.spyOn(field, 'getBoundingClientRect').mockImplementation(() => ({ bottom }) as DOMRect);
    field.scrollIntoView = vi.fn(() => { bottom = 0; });
    field.focus();
    show(376, 338);
    expect(field.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it('leaves the cursor of a terminal to the terminal', () => {
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => { run(0); return 0; });
    const terminal = document.body.appendChild(document.createElement('div'));
    terminal.className = 'xterm';
    const field = terminal.appendChild(document.createElement('textarea'));
    field.scrollIntoView = vi.fn();
    field.focus();
    show(376, 0);
    expect(field.scrollIntoView).not.toHaveBeenCalled();
  });
});
