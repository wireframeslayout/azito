import { describe, expect, it } from 'vitest';
import { titleFromControlResponse } from './records';

describe('titleFromControlResponse', () => {
  it('reads the title of a successful answer to a title request', () => {
    expect(titleFromControlResponse({
      type: 'control_response',
      response: { subtype: 'success', request_id: 'title:abc', response: { title: '表の並び順が保存されない' } },
    })).toBe('表の並び順が保存されない');
  });

  it.each([
    ['no title', { type: 'control_response', response: { subtype: 'success', request_id: 'title:def', response: { title: null } } }],
    ['a title that is not a string', { type: 'control_response', response: { subtype: 'success', request_id: 'title:def', response: { title: 1 } } }],
    ['no response body', { type: 'control_response', response: { subtype: 'success', request_id: 'title:def' } }],
    ['an error answer', { type: 'control_response', response: { subtype: 'error', request_id: 'title:def', error: 'no' } }],
    ['another request', { type: 'control_response', response: { subtype: 'success', request_id: 'other', response: { title: 'x' } } }],
    ['no request ID', { type: 'control_response', response: { subtype: 'success', response: { title: 'x' } } }],
    ['no response object', { type: 'control_response' }],
    ['another kind of line', { type: 'assistant', response: { subtype: 'success', request_id: 'title:abc', response: { title: 'x' } } }],
  ])('returns null for %s', (_name, line) => {
    expect(titleFromControlResponse(line)).toBeNull();
  });
});
