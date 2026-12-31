import { describe, expect, it } from 'vitest';
import { ReadPlaces } from './ReadPlaces';

const FULL = { toAsk: 0, toStart: 1 };
const ROOM = { toAsk: 1, toStart: 1 };

/** A read that left one to be asked about on page 21 and came to the end. */
function leftOnPage21(): ReadPlaces {
  const places = new ReadPlaces();
  places.keep(1, 's', { from: 1, resume: null, left: [{ page: 21, kind: 'toAsk' }] });
  return places;
}

describe('ReadPlaces', () => {
  it('goes on from where a read stopped, and returns to what it left once there is room for it', () => {
    const places = new ReadPlaces();
    places.keep(1, 's', { from: 1, resume: 9, left: [{ page: 3, kind: 'toAsk' }] });
    expect(places.from(1, 's', FULL)).toBe(9);
    expect(places.from(1, 's', ROOM)).toBe(3);
  });

  it('keeps the way back through reads that do not come to that page', () => {
    const places = leftOnPage21();
    places.keep(1, 's', { from: 1, resume: 3, left: [] });
    expect(places.from(1, 's', FULL)).toBe(3);
    expect(places.from(1, 's', ROOM)).toBe(21);
    // Going over page 21 from before it: what is there was said again, or taken.
    places.keep(1, 's', { from: 3, resume: 30, left: [] });
    expect(places.from(1, 's', ROOM)).toBe(30);
  });

  it('keeps the way back when a later part is read to the end', () => {
    const places = leftOnPage21();
    places.keep(1, 's', { from: 25, resume: null, left: [] });
    expect(places.from(1, 's', ROOM)).toBe(21);
  });

  it('starts over under other settings and once forgotten', () => {
    const places = leftOnPage21();
    expect(places.from(1, 'other', ROOM)).toBe(1);
    places.forget(1);
    expect(places.from(1, 's', ROOM)).toBe(1);
  });
});
