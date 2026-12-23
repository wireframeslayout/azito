import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadBindings, loadChordMs, saveBindings, saveChordMs } from './bindingsStorage';
import { formatKeySpec, parseKeySpec } from './keySpec';
const storage = () => { const data = new Map<string, string>(); return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value) }; };
afterEach(() => vi.unstubAllGlobals());
describe('binding storage', () => {
  it('round trips disabled and assigned bindings', () => { vi.stubGlobal('localStorage', storage()); expect(saveBindings({ 'search.open': null })).toBe(true); expect(loadBindings()['search.open']).toBeNull(); expect(saveChordMs(500)).toBe(true); expect(loadChordMs()).toBe(500); expect(localStorage.getItem('azito-hotkeys')).not.toBeNull(); expect(localStorage.getItem('azito-hotkeys-chord-ms')).toBe('500'); });
  it('restores defaults on corrupt data', () => { const s = storage(); s.setItem('azito-hotkeys', '{'); vi.stubGlobal('localStorage', s); vi.spyOn(console, 'warn').mockImplementation(() => {}); expect(formatKeySpec(loadBindings()['search.open']!)).toBe('Shift Shift'); vi.restoreAllMocks(); });
  it('fills a missing action from the default', () => {
    const s = storage(); s.setItem('azito-hotkeys', JSON.stringify({})); vi.stubGlobal('localStorage', s);
    expect(formatKeySpec(loadBindings()['search.open']!)).toBe('Shift Shift');
  });
  it('ignores unknown actions without discarding known bindings', () => {
    const s = storage(); s.setItem('azito-hotkeys', JSON.stringify({ 'search.open': { text: 'Ctrl+K' }, 'future.action': { text: 'Ctrl+R' } })); vi.stubGlobal('localStorage', s);
    expect(formatKeySpec(loadBindings()['search.open']!)).toBe('Ctrl+K');
  });
  it('reports inaccessible storage', () => { vi.stubGlobal('localStorage', { setItem: () => { throw Error('denied'); } }); vi.spyOn(console, 'warn').mockImplementation(() => {}); expect(saveChordMs(300)).toBe(false); vi.restoreAllMocks(); });
  it.each([
    'null', '[]', '"Ctrl+K"',
    '{"search.open":"Ctrl+K"}', '{"search.open":{}}', '{"search.open":{"text":"Banana"}}',
    '{"search.open":{"text":"Ctrl+K","extra":1}}', '{"search.open":{"text":"Ctrl+K","windowMs":-1}}', '{"search.open":{"text":"Ctrl+K","windowMs":"1"}}',
  ])('restores the default for the stored value %s', (raw) => {
    const s = storage(); s.setItem('azito-hotkeys', raw); vi.stubGlobal('localStorage', s); vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(formatKeySpec(loadBindings()['search.open']!)).toBe('Shift Shift'); vi.restoreAllMocks();
  });
  it.each(['250', '"300"', 'null', '{'])('restores the default interval for the stored value %s', (raw) => {
    const s = storage(); s.setItem('azito-hotkeys-chord-ms', raw); vi.stubGlobal('localStorage', s); vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(loadChordMs()).toBe(300); vi.restoreAllMocks();
  });
});
