import { expect, it } from 'vitest';
import { createShiftTap } from './shiftTap';
const event = (key: string, extra: Partial<KeyboardEvent> = {}): KeyboardEvent => ({ key, repeat: false, isComposing: false, ctrlKey: false, metaKey: false, altKey: false, keyCode: 0, ...extra }) as KeyboardEvent;
it('accepts Shift pressed and released alone', () => { const tap = createShiftTap(); tap.down(event('Shift'), 0); expect(tap.up(event('Shift'), 80, 300)).toBe(true); });
it('rejects Shift used for a capital letter', () => { const tap = createShiftTap(); tap.down(event('Shift'), 0); tap.down(event('A'), 20); expect(tap.up(event('Shift'), 80, 300)).toBe(false); });
it('rejects a long hold, even with key repeat', () => { const tap = createShiftTap(); tap.down(event('Shift'), 0); tap.down(event('Shift', { repeat: true }), 290); expect(tap.up(event('Shift'), 400, 300)).toBe(false); });
it('rejects Shift with another modifier and after a cancel', () => {
  const tap = createShiftTap();
  tap.down(event('Shift', { ctrlKey: true }), 0); expect(tap.up(event('Shift'), 50, 300)).toBe(false);
  tap.down(event('Shift'), 100); tap.cancel(); expect(tap.up(event('Shift'), 150, 300)).toBe(false);
});
it('rejects Shift during an IME composition', () => { const tap = createShiftTap(); tap.down(event('Shift', { isComposing: true }), 0); expect(tap.up(event('Shift'), 50, 300)).toBe(false); });
