import { expect, it, vi } from 'vitest';
import { pairingLink, takePairingCode } from './pairingLink';

it('reads the code from the fragment and removes it from the address', () => {
  const replaceState = vi.fn();
  expect(takePairingCode({ hash: '#pair=ABCD-EFGH', pathname: '/settings', search: '?a=1' }, { replaceState, state: null })).toBe('ABCD-EFGH');
  expect(replaceState).toHaveBeenCalledWith(null, '', '/settings?a=1');
});

it('leaves other fragments alone', () => {
  const replaceState = vi.fn();
  expect(takePairingCode({ hash: '#top', pathname: '/', search: '' }, { replaceState, state: null })).toBe('');
  expect(replaceState).not.toHaveBeenCalled();
});

it('puts the code in the fragment, never in the query', () => {
  expect(new URL(pairingLink('https://hub.example', 'ABCD-EFGH')).search).toBe('');
});
