import { formatKeySpec, parseKeySpec, type KeySpec } from './keySpec';

export type HotkeyAction = 'search.open';
export type Bindings = Record<HotkeyAction, KeySpec | null>;
const BINDINGS_KEY = 'azito-hotkeys';
const CHORD_KEY = 'azito-hotkeys-chord-ms';
const CHORD_CHOICES: readonly number[] = [200, 300, 500];
const DEFAULT_CHORD_MS = 300;
const defaults = (): Bindings => ({ 'search.open': parseKeySpec('Shift Shift') });

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isChordMs = (value: unknown): value is number => typeof value === 'number' && CHORD_CHOICES.includes(value);

/** Reads one stored binding (`null` = disabled). Throws on anything this version did not write. */
function decodeSpec(value: unknown): KeySpec | null {
  if (value === null) return null;
  if (!isRecord(value) || typeof value.text !== 'string') throw new Error('Invalid stored key binding');
  const { text, windowMs, ...unknownKeys } = value;
  if (Object.keys(unknownKeys).length > 0) throw new Error('Invalid stored key binding');
  if (windowMs === undefined) return parseKeySpec(value.text);
  if (typeof windowMs !== 'number' || !Number.isFinite(windowMs) || windowMs <= 0) throw new Error('Invalid stored key interval');
  return { ...parseKeySpec(value.text), windowMs };
}

export function loadBindings(): Bindings {
  try {
    const raw = localStorage.getItem(BINDINGS_KEY);
    if (raw === null) return defaults();
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value)) throw new Error('Invalid stored key bindings');
    const result = defaults();
    for (const action of Object.keys(result) as HotkeyAction[]) {
      if (value[action] !== undefined) result[action] = decodeSpec(value[action]);
    }
    return result;
  } catch (error) { console.warn('Invalid or unavailable hotkey bindings', error); return defaults(); }
}
export function saveBindings(bindings: Bindings): boolean {
  try { localStorage.setItem(BINDINGS_KEY, JSON.stringify(Object.fromEntries(Object.entries(bindings).map(([key, value]) => [key, value && { text: formatKeySpec(value), ...(value.windowMs === undefined ? {} : { windowMs: value.windowMs }) }])))); return true; }
  catch (error) { console.warn('Could not save hotkey bindings', error); return false; }
}
export function loadChordMs(): number {
  try {
    const raw = localStorage.getItem(CHORD_KEY);
    if (raw === null) return DEFAULT_CHORD_MS;
    const value: unknown = JSON.parse(raw);
    if (!isChordMs(value)) throw new Error('Invalid stored key interval');
    return value;
  } catch (error) { console.warn('Invalid or unavailable hotkey interval', error); return DEFAULT_CHORD_MS; }
}
export function saveChordMs(ms: number): boolean {
  try {
    if (!isChordMs(ms)) throw new Error('Unsupported key interval');
    localStorage.setItem(CHORD_KEY, JSON.stringify(ms));
    return true;
  } catch (error) { console.warn('Could not save hotkey interval', error); return false; }
}
