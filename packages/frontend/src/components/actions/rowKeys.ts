// What a key pressed on a row asks for. No React.

import { isImeKey } from '../../lib/ime';

export type RowIntent =
  | { type: 'move'; step: 1 | -1 }
  | { type: 'pick'; index: number }
  | { type: 'comment' | 'open' | 'send' };

/** Null: the key is none of the list's. Only the arrows are taken while they are held down. */
export function rowIntent(event: KeyboardEvent): RowIntent | null {
  const { key, ctrlKey, metaKey, altKey, shiftKey, repeat } = event;
  if (isImeKey(event) || altKey) return null;
  if (ctrlKey || metaKey) return key === 'Enter' && !repeat ? { type: 'send' } : null;
  if (key === 'ArrowUp' || key === 'ArrowDown') return shiftKey ? null : { type: 'move', step: key === 'ArrowUp' ? -1 : 1 };
  if (repeat) return null;
  if (key === 'Enter') return shiftKey ? null : { type: 'open' };
  if (/^[1-6]$/.test(key)) return { type: 'pick', index: Number(key) - 1 };
  return key.toLowerCase() === 'n' ? { type: 'comment' } : null;
}
