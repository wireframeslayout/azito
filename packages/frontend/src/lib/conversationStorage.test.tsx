import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setUiToken } from '../api/token';
import { loadHistory, pushHistory } from '../components/transcript/inputHistory';
import { forgetDrafts, getDraft, writeDraft } from '../components/transcript/composerDraftStore';
import { loadDraft, saveAttachments, saveDraft, saveSentPaths } from '../components/transcript/transcriptDrafts';
import { connectOutbox, enqueue } from './chatOutbox';
import { applyStorageScope, countUnsentWork, handlingOf } from './conversationStorage';

const MARK = 'MARK-652';
const attachment = { path: `/home/u/.azito/attachments/w1/${MARK}.txt`, name: `${MARK}.txt`, size: 1, mediaType: 'text/plain' };
const everything = () => [localStorage, sessionStorage]
  .flatMap((storage) => Object.keys(storage).map((key) => `${key}=${storage.getItem(key)}`)).join('\n');

/** As a browser used with a key that operates: one of everything that is made from a conversation. */
function useAsOperator(): void {
  applyStorageScope('full');
  localStorage.setItem('active-windows-finished', JSON.stringify([{ label: MARK, taskTitle: MARK }]));
  localStorage.setItem('azito-notifications', JSON.stringify([{ messageParams: { title: MARK } }]));
  pushHistory(MARK);
  saveDraft('session-1', MARK);
  saveDraft('new-2', MARK);
  saveAttachments('session-3', [attachment]);
  saveSentPaths('session-1', [attachment.path]);
  enqueue(1, MARK);
  localStorage.setItem('azito:chat-pending:1', MARK);
  localStorage.setItem('workspace-tabs', JSON.stringify([
    { id: 'chat:1', type: 'chat', label: MARK, chatData: { sessionId: 1 } },
    { id: 'task:7', type: 'task', label: MARK, entityId: 7 },
    { id: 'file:local:/a', type: 'file', label: 'a' },
  ]));
  localStorage.setItem('workspace-tabs-3', JSON.stringify([{ label: MARK }]));
  localStorage.setItem('azito.frame.next.tabs', JSON.stringify({
    v: 1, activeId: 'chat:1', tabs: [{ id: 'chat:1', kind: 'chat', title: MARK }, { id: 'x', kind: 'newer', title: MARK }, { id: 'f', kind: 'file', title: 'a' }],
  }));
  localStorage.setItem('azito.frame.next.tabs.broken', MARK);
  localStorage.setItem('a-key-nobody-listed', MARK);
  sessionStorage.setItem('another-unlisted', MARK);
  localStorage.setItem('azito-language', 'ja');
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  forgetDrafts();
});
afterEach(() => { vi.useRealTimers(); });

describe('applyStorageScope', () => {
  it('leaves nothing made from a conversation when the key becomes a read-only one', () => {
    useAsOperator();
    applyStorageScope('read');
    expect(everything()).not.toContain(MARK);
    expect(localStorage.getItem('azito-language')).toBe('ja');
    expect(JSON.parse(localStorage.getItem('workspace-tabs')!).map((tab: { label: string }) => tab.label)).toEqual([expect.any(String), '#7', 'a']);
    expect(JSON.parse(localStorage.getItem('azito.frame.next.tabs')!).tabs.map((tab: { title: string | null }) => tab.title)).toEqual([null, null, 'a']);
  });

  it('deletes saved tabs that cannot be read', () => {
    applyStorageScope('full');
    localStorage.setItem('workspace-tabs', `{${MARK}`);
    localStorage.setItem('azito.frame.next.tabs', `{${MARK}`);
    applyStorageScope('read');
    expect(everything()).not.toContain(MARK);
  });

  it('changes nothing between keys that operate', () => {
    useAsOperator();
    const before = everything();
    applyStorageScope('full');
    expect(everything()).toBe(before);
  });

  it('keeps what a read-only device has when it is only loaded again', () => {
    applyStorageScope('read');
    localStorage.setItem('azito-notifications', 'its own');
    applyStorageScope('read');
    expect(localStorage.getItem('azito-notifications')).toBe('its own');
  });

  it('sweeps again for a tab that was last used with a key that operates', () => {
    applyStorageScope('read');
    // Another tab, not loaded again yet, wrote after the sweep.
    localStorage.setItem('azito-notifications', MARK);
    sessionStorage.setItem('azito.browserScope', 'full');
    applyStorageScope('read');
    expect(everything()).not.toContain(MARK);
  });
});

describe('what runs after the sweep', () => {
  it('does not write a debounced draft back, by its timer or on pagehide', () => {
    vi.useFakeTimers();
    applyStorageScope('full');
    writeDraft('session-9', MARK);
    applyStorageScope('read');
    window.dispatchEvent(new Event('pagehide'));
    vi.runAllTimers();
    expect(getDraft('session-9').text).toBe(MARK);
    expect(everything()).not.toContain(MARK);
  });

  it('does not write the input history or the paths of a send back', () => {
    useAsOperator();
    applyStorageScope('read');
    pushHistory(MARK);
    saveSentPaths('session-1', [attachment.path]);
    saveAttachments('session-1', [attachment]);
    saveDraft('session-1', MARK);
    expect(loadHistory()).toEqual([]);
    expect(loadDraft('session-1')).toBe('');
    expect(everything()).not.toContain(MARK);
  });

  it('neither sends nor writes back a message that was waiting', async () => {
    applyStorageScope('full');
    enqueue(5, MARK);
    applyStorageScope('read');
    const post = vi.fn();
    connectOutbox(5, { post, refused: vi.fn() });
    await Promise.resolve();
    expect(post).not.toHaveBeenCalled();
    expect(enqueue(5, MARK)).toBe(false);
    expect(everything()).not.toContain(MARK);
  });
});

describe('a browser last used as a read-only device, now with the UI token', () => {
  it('writes before the hub has said what the key may do', () => {
    applyStorageScope('read');
    setUiToken('ui-token');
    pushHistory('kept');
    saveDraft('session-1', 'kept');
    expect(loadHistory()).toEqual(['kept']);
    expect(loadDraft('session-1')).toBe('kept');
    expect(enqueue(1, 'kept')).toBe(true);
  });
});

describe('countUnsentWork', () => {
  it('counts inputs, also those of no conversation yet, and messages the hub does not have', () => {
    applyStorageScope('full');
    saveDraft('session-1', 'a');
    saveAttachments('session-1', [attachment]);
    saveDraft('new-2', 'b');
    saveDraft('new-thread-4', 'c');
    enqueue(1, 'd');
    localStorage.setItem('azito:chat-outbox:1:x:y', JSON.stringify({ id: 'y', text: 'e', at: 'x', accepted: true }));
    expect(countUnsentWork()).toEqual({ drafts: 3, queued: 1 });
  });
});

const sources = import.meta.glob<string>(['../**/*.{ts,tsx}', '!../**/*.test.{ts,tsx}', '!../test/**'], { query: '?raw', import: 'default', eager: true });

/** Keys of the calls whose first argument does not say them. A new call of that kind is added here. */
const COMPUTED: Record<string, string[]> = {
  'api/token.ts probe': ['azito_ui_token_probe'],
  'components/ResizablePane.tsx storageKey': [],
  'components/frame/next/tabs/tabsStorage.ts BROKEN_TABS_KEY': ['azito.frame.next.tabs.broken'],
  'components/workspace/ActiveWindowsSection.tsx storageKey': ['active-windows-collapsed', 'azito.frame.next.activeWindowsCollapsed'],
  'components/transcript/transcriptDrafts.ts draftKey(sessionId)': ['azito.transcript.draft.session-1'],
  'hooks/usePaneLayout.ts storageKey': ['workspace-layout'],
  'hooks/useProjectRail.ts key': ['project-rail-pinned', 'project-rail-recent'],
  'hooks/useTabPersistence.ts effectiveKey': ['workspace-tabs'],
  'hooks/useTabPersistence.ts activeKey': ['workspace-tabs-active'],
  'lib/chatOutbox.ts keyOf(sessionId, item)': ['azito:chat-outbox:1:'],
  'lib/conversationStorage.ts key': [],
  'lib/windowViewMode.ts viewModeStorageKey(windowId)': ['azito.windowView.1'],
};

/** The first argument of a call whose `(` ends just before `from`. */
function firstArgument(source: string, from: number): string {
  let depth = 0;
  for (let index = from; index < source.length; index++) {
    const char = source[index];
    if (char === '(') depth++;
    else if (char === ')') depth--;
    else if (char === ',' && depth === 0) return source.slice(from, index).trim();
  }
  throw new Error('unterminated call');
}

const constantIn = (source: string, name: string): string | undefined => new RegExp(`const ${name} = '([^']*)'`).exec(source)?.[1];
const constant = (file: string, name: string): string | undefined =>
  constantIn(sources[file], name) ?? Object.values(sources).map((source) => constantIn(source, name)).find((value) => value !== undefined);

/** The key, or the part it starts with; undefined when the text does not say it. */
function keysOf(file: string, argument: string): string[] | undefined {
  const literal = /^'([^']*)'$/.exec(argument)?.[1];
  if (literal !== undefined) return [literal];
  if (/^[A-Z_]+$/.test(argument)) {
    const value = constant(file, argument);
    return value === undefined ? undefined : [value];
  }
  const template = /^`(.*)`$/.exec(argument)?.[1];
  if (template === undefined) return undefined;
  const head = template.replace(/^\$\{([A-Z_]+)\}/, (whole, name: string) => constant(file, name) ?? whole).split('${')[0];
  return head === '' ? undefined : [head];
}

describe('every key this app writes', () => {
  const calls = Object.entries(sources).flatMap(([file, source]) =>
    [...source.matchAll(/\.setItem\(/g)].map((match) => ({ file, argument: firstArgument(source, match.index + match[0].length) })));
  const nameOf = (file: string) => file.replace(/^\.\//, 'lib/').replace(/^\.\.\//, '');

  it('is listed as kept, rewritten or forgotten (lib/conversationStorage.ts: a new key has to be one of them)', () => {
    expect(calls.length).toBeGreaterThan(30);
    const unlisted = calls.flatMap(({ file, argument }) => {
      const keys = COMPUTED[`${nameOf(file)} ${argument}`] ?? keysOf(file, argument);
      if (!keys) return [`${nameOf(file)} ${argument}: say its keys in COMPUTED`];
      return keys.filter((key) => handlingOf(key) === 'unlisted').map((key) => `${nameOf(file)} ${key}`);
    });
    expect(unlisted).toEqual([]);
  });

  it('has no entry here for a call that is gone', () => {
    const present = new Set(calls.map(({ file, argument }) => `${nameOf(file)} ${argument}`));
    expect(Object.keys(COMPUTED).filter((name) => !present.has(name))).toEqual([]);
  });

  it('is in localStorage or sessionStorage: the only other store holds the terminal background', () => {
    const others = Object.entries(sources).filter(([, source]) => /indexedDB\.open|\bcaches\.\w/.test(source)).map(([file]) => nameOf(file));
    expect(others).toEqual(['lib/imageStore.ts']);
  });
});
