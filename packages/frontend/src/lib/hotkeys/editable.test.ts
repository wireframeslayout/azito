import { expect, it } from 'vitest';
import { isEditableTarget, isSpaceActivatable } from './editable';
it('recognizes editing areas and terminals', () => {
  for (const html of ['<input>', '<div role="textbox"><span></span></div>', '<textarea></textarea>', '<div contenteditable="true"><span></span></div>', '<div class="xterm"><span></span></div>']) {
    const container = document.createElement('div'); container.innerHTML = html;
    expect(isEditableTarget(container.querySelector('span') ?? container.firstElementChild)).toBe(true);
  }
  expect(isEditableTarget(document.createElement('button'))).toBe(false);
});
it('takes a focusable row of a grid, but not a row of a plain table, as operated with Space', () => {
  const container = document.createElement('div');
  container.innerHTML = '<div role="grid"><div role="row" tabindex="-1" id="grid"><span></span></div></div><table><tbody><tr role="row" id="table"><td></td></tr></tbody></table><div role="row" tabindex="0" id="alone"></div>';
  expect(isSpaceActivatable(container.querySelector('#grid span'))).toBe(true);
  expect(isSpaceActivatable(container.querySelector('#table td'))).toBe(false);
  expect(isSpaceActivatable(container.querySelector('#alone'))).toBe(false);
});
