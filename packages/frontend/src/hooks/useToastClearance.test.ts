// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useToastClearance } from './useToastClearance';

it('keeps the toasts above the highest bar, whichever of the others goes', () => {
  const bar = (top: number) => ({ current: { getBoundingClientRect: () => ({ top, bottom: window.innerHeight }) } as HTMLElement });
  const tall = bar(window.innerHeight - 90);
  const hidden = { current: { getBoundingClientRect: () => ({ top: 0, bottom: 0 }) } as HTMLElement };
  const lift = () => document.documentElement.style.getPropertyValue('--toast-lift');
  const first = renderHook(() => useToastClearance(tall, true));
  const second = renderHook(() => useToastClearance(hidden, true));
  expect(lift()).toBe('78px');
  second.unmount();
  expect(lift()).toBe('78px');
  first.unmount();
  expect(lift()).toBe('');
});
