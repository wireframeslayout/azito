// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, useEffect } from 'react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import i18n from '../../../../i18n';
import ExclusiveView from './exclusiveView';

/** What was put up and taken down, in order; and how many were up at once. */
let log: string[] = [];
let up = 0;
let most = 0;

function Content({ name }: { name: string }) {
  useEffect(() => {
    up += 1;
    most = Math.max(most, up);
    log.push(`+${name}`);
    return () => { up -= 1; log.push(`-${name}`); };
  }, [name]);
  return <p>content {name}</p>;
}

type Places = Record<string, boolean>;
const screenOf = (places: Places) => (
  <StrictMode>
    {Object.entries(places).map(([name, isVisible]) => (
      <ExclusiveView key={name} viewKey="same" isVisible={isVisible}>{() => <Content name={name} />}</ExclusiveView>
    ))}
  </StrictMode>
);
const drawn = () => screen.queryAllByText(/^content /).map((node) => node.textContent);
const showHere = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show here' })); });

beforeEach(async () => {
  log = [];
  up = 0;
  most = 0;
  await i18n.changeLanguage('en');
});
afterEach(cleanup);

it('draws the content in the place seen first, and tells the others', () => {
  render(screenOf({ a: true, b: true }));
  expect(drawn()).toEqual(['content a']);
  expect(screen.getAllByText('Shown in another place')).toHaveLength(1);
  expect(most).toBe(1);
});

it('moves to where it is asked for, the other side taken down first', async () => {
  render(screenOf({ a: true, b: true }));
  log = [];
  await showHere();
  expect(drawn()).toEqual(['content b']);
  expect(log[0]).toBe('-a');
  await showHere();
  expect(drawn()).toEqual(['content a']);
  expect(most).toBe(1);
});

it('leaves the keyboard on the place it was asked for in', async () => {
  render(screenOf({ a: true, b: true }));
  await showHere();
  expect(document.activeElement).toHaveTextContent('content b');
});

it('goes on to the place seen longest when its holder is hidden or gone', () => {
  const view = render(screenOf({ a: true, b: false, c: true }));
  view.rerender(screenOf({ a: true, b: true, c: true }));
  view.rerender(screenOf({ a: false, b: true, c: true }));
  expect(drawn()).toEqual(['content c']);
  view.rerender(screenOf({ b: true }));
  expect(drawn()).toEqual(['content b']);
  expect(screen.queryByText('Shown in another place')).toBeNull();
  expect(most).toBe(1);
});

it('draws nothing where it is not seen', () => {
  const view = render(screenOf({ a: true }));
  view.rerender(screenOf({ a: false }));
  expect(drawn()).toEqual([]);
  expect(up).toBe(0);
});
