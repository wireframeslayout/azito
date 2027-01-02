import { describe, expect, it } from 'vitest';
import type { NextTab, TabKindName } from '../tabs/tabTypes';
import { currentDestination, DESTINATIONS, hasBackBar, hidesBottomMenu, isMenuPlace } from './destinations';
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

describe('what a narrow screen gives up to what is on it', () => {
  const ok = (kind: string, data: object) => ({ status: 'ok', kind, data }) as unknown as NextTab;

  it('draws no bar with "back" over the places of the bottom menu', () => {
    expect([ok('actions', {}), ok('new-thread', {})].map(isMenuPlace)).toEqual([true, true]);
    expect([ok('project', { projectId: 1 }), ok('actions', { threadId: 3 }), ok('terminal', {}), ok('thread', { threadId: 1 }), { status: 'unknown' } as unknown as NextTab].map(isMenuPlace))
      .toEqual([false, false, false, false, false]);
  });

  it('hides the bottom menu inside a thread or a conversation, and on an item that covers its list', () => {
    expect(hidesBottomMenu(none, '/', 'thread', false)).toBe(true);
    expect(hidesBottomMenu(none, '/', 'chat', false)).toBe(true);
    expect(hidesBottomMenu(none, '/', 'actions', false)).toBe(false);
    expect(hidesBottomMenu(none, '/', 'actions', true)).toBe(true);
    expect(hidesBottomMenu(none, '/', 'terminal', false)).toBe(false);
    // The history may still name an item that is not over the list (its list is being read, or could not be).
    expect(hidesBottomMenu({ ...none, detail: { list: 'actions', item: 'action:1', kind: 'confirm' } }, '/', 'actions', false)).toBe(false);
    // The list of threads and a page over the tabs keep it.
    expect(hidesBottomMenu({ ...none, list: true }, '/', 'thread', true)).toBe(false);
    expect(hidesBottomMenu(none, '/settings/appearance', 'thread', true)).toBe(false);
  });

  it('leaves a "back" on every kind of screen, in every state, that has no bottom menu', () => {
    // Every kind is named: a new one does not type-check until it is here.
    const kinds: Record<TabKindName, object> = {
      thread: { threadId: 1 }, chat: {}, actions: {}, 'automation-fires': {}, 'new-thread': {}, automation: {}, project: {},
      'thread-archive': {}, file: {}, 'storage-file': {}, diff: {}, git: {}, conversations: {}, 'new-chat': {}, references: {},
      activity: {}, workflow: {}, files: {}, terminal: {}, browser: {}, 'thread-actions': {},
    };
    const tabs = [...Object.entries(kinds).map(([kind, data]) => ok(kind, data)), ok('actions', { threadId: 3 })];
    // Loading, failed and empty have no "back" of their own; what has come may have one.
    for (const tab of tabs) {
      for (const ownBack of [false, true]) {
        const kind = (tab as { kind: TabKindName }).kind;
        if (hidesBottomMenu(none, '/', kind, ownBack)) expect({ kind, ownBack, back: ownBack || hasBackBar(tab, ownBack) }).toMatchObject({ back: true });
      }
    }
  });
});
