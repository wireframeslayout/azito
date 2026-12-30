import { describe, expect, it } from 'vitest';
import { rowIntent } from './rowKeys';

const press = (key: string, over: Partial<KeyboardEvent> = {}) => rowIntent({
  key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, keyCode: 0, ...over,
} as KeyboardEvent);

describe('the keys of a row', () => {
  it('reads each key', () => {
    expect(press('ArrowUp')).toEqual({ type: 'move', step: -1 });
    expect(press('ArrowDown', { repeat: true })).toEqual({ type: 'move', step: 1 });
    expect(press('6')).toEqual({ type: 'pick', index: 5 });
    expect(press('N', { shiftKey: true })).toEqual({ type: 'comment' });
    expect(press('Enter')).toEqual({ type: 'open' });
    expect(press('Enter', { ctrlKey: true })).toEqual({ type: 'send' });
    expect(press('Enter', { metaKey: true })).toEqual({ type: 'send' });
  });

  it.each<[string, string, Partial<KeyboardEvent>]>([
    ['a number out of reach', '7', {}],
    ['a held number', '1', { repeat: true }],
    ['a held send', 'Enter', { ctrlKey: true, repeat: true }],
    ['a conversion', 'Enter', { isComposing: true }],
    ['a conversion that Safari has ended', 'Enter', { keyCode: 229 }],
    ['a browser shortcut', '1', { ctrlKey: true }],
    ['Alt', 'n', { altKey: true }],
    ['Escape', 'Escape', {}],
  ])('takes nothing from %s', (_name, key, over) => {
    expect(press(key, over)).toBeNull();
  });
});
