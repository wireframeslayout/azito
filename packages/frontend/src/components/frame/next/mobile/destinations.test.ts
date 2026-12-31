import { describe, expect, it } from 'vitest';
import { currentDestination, DESTINATIONS } from './destinations';
import { layerState, readLayers } from './mobileLayers';

const none = { list: false, unprompted: false, sheet: null, detail: null };

describe('the place the bottom menu marks', () => {
  it.each([
    ['/', 'thread', 'threads'],
    ['/', 'chat', 'threads'],
    ['/', 'actions', 'actions'],
    ['/', 'new-thread', 'newThread'],
    ['/', 'project', 'projects'],
    ['/', 'thread-archive', 'menu'],
    ['/', 'terminal', null],
    ['/', null, null],
    ['/projects', 'thread', 'projects'],
    ['/projects/new', 'thread', 'projects'],
    ['/servers', 'thread', 'menu'],
    ['/settings/appearance', 'thread', 'menu'],
  ] as const)('is by what is on screen: %s with a %s tab', (pathname, kind, place) => {
    expect(currentDestination(none, pathname, kind)).toBe(place);
  });

  it('is the threads while their list is shown, and the menu while its sheet is open over it', () => {
    expect(currentDestination({ ...none, list: true }, '/', 'actions')).toBe('threads');
    expect(currentDestination({ ...none, list: true, sheet: 'menu' }, '/', 'actions')).toBe('menu');
    expect(currentDestination({ ...none, sheet: 'tabs:' }, '/', 'thread')).toBe('threads');
  });

  it('has five places', () => {
    expect(DESTINATIONS.map((place) => place.id)).toEqual(['threads', 'actions', 'newThread', 'projects', 'menu']);
  });
});

describe('the layers of a history entry', () => {
  it('are read back as they were put, beside what else the entry holds', () => {
    const state = layerState({ from: 'global' }, { list: true, unprompted: false, sheet: 'menu', detail: null });
    expect(state).toMatchObject({ from: 'global' });
    expect(readLayers(state)).toEqual({ list: true, unprompted: false, sheet: 'menu', detail: null });
    expect(readLayers(layerState(state, none))).toEqual(none);
    expect(readLayers(null)).toEqual(none);
  });
});
