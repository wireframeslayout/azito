import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setUiToken } from '../api/token';
import { loadHistory, pushHistory } from '../components/transcript/inputHistory';
import { forgetDrafts, getDraft, writeDraft } from '../components/transcript/composerDraftStore';
import { loadDraft, saveAttachments, saveDraft, saveSentPaths } from '../components/transcript/transcriptDrafts';
import { connectOutbox, enqueue } from './chatOutbox';
import { saveDraftChoices } from '../components/chat/draftChoices';
import { saveNewRequest } from '../components/chat/newRequest';
import { confirmedScope } from './browserScope';
import { applyStorageScope, countUnsentWork, handlingOf } from './conversationStorage';

const MARK = 'MARK-652';
const READ_TOKEN = 'azt.client.7.secret';
const attachment = { path: `/home/u/.azito/attachments/w1/${MARK}.txt`, name: `${MARK}.txt`, size: 1, mediaType: 'text/plain' };
const everything = () => [localStorage, sessionStorage]
  .flatMap((storage) => Object.keys(storage).map((key) => `${key}=${storage.getItem(key)}`)).join('\n');

/** The key is changed to a read-only one, and the hub has said so. */
function becomeReadOnly(): void {
  setUiToken(READ_TOKEN);
  applyStorageScope('read');
}

/** As a browser used with a key that operates: one of everything that is made from a conversation. */
function useAsOperator(): void {
  setUiToken('ui-token');
  applyStorageScope('full');
  localStorage.setItem('active-windows-finished', JSON.stringify([{ label: MARK, taskTitle: MARK }]));
  localStorage.setItem('azito-notifications', JSON.stringify([{ messageParams: { title: MARK } }]));
  pushHistory(MARK);
  saveDraft('session-1', MARK);
  saveDraft('new-2', MARK);
  saveNewRequest('new-thread', { target: MARK, id: 'r' });
  saveDraftChoices('new-thread', { projectId: 1, serverName: 'local', cwd: `/w/${MARK}` });
  saveAttachments('session-3', [attachment]);
  saveSentPaths('session-1', [attachment.path]);
  enqueue(1, MARK, 'queued');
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
  it('keeps no window name of a terminal tab: one opened by its ref goes, with the panes that list it', () => {
    const ref = `{"kind":"tmux","workspace":"main","window":"${MARK}"}`;
    localStorage.setItem('azito.frame.next.tabs', JSON.stringify({
      v: 1,
      activeId: MARK,
      layout: { root: { type: 'pane', id: 'p1', tabIds: [MARK], activeTabId: MARK }, focusedPaneId: 'p1' },
      tabs: [
        { id: MARK, kind: 'terminal', title: MARK, openerId: null, data: { serverName: 'local', pane: 1, ref } },
        { id: 'terminal:local::w7.1', kind: 'terminal', title: MARK, openerId: MARK, data: { serverName: 'local', pane: 1, windowId: 7 } },
      ],
    }));
    applyStorageScope('read');
    const saved = localStorage.getItem('azito.frame.next.tabs')!;
    expect(saved).not.toContain(MARK);
    expect(JSON.parse(saved).tabs).toMatchObject([{ id: 'terminal:local::w7.1', title: null, openerId: null }]);
  });

  it('leaves nothing made from a conversation when the key becomes a read-only one', () => {
    useAsOperator();
    becomeReadOnly();
    expect(everything()).not.toContain(MARK);
    expect(localStorage.getItem('azito-language')).toBe('ja');
    expect(JSON.parse(localStorage.getItem('workspace-tabs')!).map((tab: { label: string }) => tab.label)).toEqual([expect.any(String), '#7', 'a']);
    expect(JSON.parse(localStorage.getItem('azito.frame.next.tabs')!).tabs.map((tab: { title: string | null }) => tab.title)).toEqual([null, null, 'a']);
  });

  it('takes the titles out of the tabs saved inside threads, and deletes the copy set aside', () => {
    useAsOperator();
    localStorage.setItem('azito.frame.next.thread.612', JSON.stringify({ v: 1, tabs: [{ id: 'chat:1', kind: 'chat', title: MARK }] }));
    localStorage.setItem('azito.frame.next.thread.612.broken', MARK);
    localStorage.setItem('azito.frame.next.threadTabs', '[612]');
    becomeReadOnly();
    expect(everything()).not.toContain(MARK);
    expect(JSON.parse(localStorage.getItem('azito.frame.next.thread.612')!).tabs).toEqual([{ id: 'chat:1', kind: 'chat', title: null }]);
    expect(localStorage.getItem('azito.frame.next.threadTabs')).toBe('[612]');
  });

  it('leaves no path of a file in a files tab saved inside a thread', () => {
    useAsOperator();
    const data = { id: 'a', threadId: 612, source: 'folder', place: { projectId: 1, serverName: 'local', root: `/${MARK}` }, path: `/${MARK}/a`, storageKey: MARK, storageName: MARK };
    localStorage.setItem('azito.frame.next.thread.612', JSON.stringify({ v: 1, tabs: [{ id: 'files:a', kind: 'files', title: null, data }] }));
    becomeReadOnly();
    expect(everything()).not.toContain(MARK);
    expect(JSON.parse(localStorage.getItem('azito.frame.next.thread.612')!).tabs[0].data).toEqual({ id: 'a', threadId: 612, source: 'folder', place: { projectId: 1, serverName: 'local' } });
  });

  it('leaves no folder or file in a tab of a project, or of the form asked for from one', () => {
    useAsOperator();
    const place = { projectId: 1, serverName: 'local', root: `/${MARK}` };
    const tabs = [
      { id: 'project:1', kind: 'project', title: 'alpha', data: { projectId: 1, section: 'git', files: { source: 'folder', place, path: `/${MARK}/a`, storageKey: MARK, storageName: MARK }, git: { serverName: 'local', path: `/${MARK}` } } },
      { id: 'new-thread', kind: 'new-thread', title: null, data: { projectId: 1, serverName: 'local', cwd: `/${MARK}` } },
    ];
    localStorage.setItem('azito.frame.next.tabs', JSON.stringify({ v: 1, tabs }));
    becomeReadOnly();
    expect(everything()).not.toContain(MARK);
    const [project, form] = JSON.parse(localStorage.getItem('azito.frame.next.tabs')!).tabs;
    expect(project).toMatchObject({ title: 'alpha', data: { projectId: 1, section: 'git', files: { source: 'folder', place: { projectId: 1, serverName: 'local' } } } });
    expect(project.data).not.toHaveProperty('git');
    expect(form.data).toEqual({ projectId: 1 });
  });

  it('leaves no page, definition or skill that the tab of a project looked at', () => {
    setUiToken(READ_TOKEN);
    const data = { projectId: 1, section: 'wiki', wiki: { page: { pageId: MARK } }, workflows: { name: MARK }, skills: { name: MARK } };
    localStorage.setItem('azito.frame.next.tabs', JSON.stringify({ v: 1, tabs: [{ id: 'project:1', kind: 'project', title: 'alpha', data }] }));
    becomeReadOnly();
    expect(JSON.parse(localStorage.getItem('azito.frame.next.tabs')!).tabs[0].data).toEqual({ projectId: 1, section: 'wiki' });
  });

  it('deletes saved tabs that cannot be read', () => {
    localStorage.setItem('workspace-tabs', `{${MARK}`);
    localStorage.setItem('azito.frame.next.tabs', `{${MARK}`);
    becomeReadOnly();
    expect(everything()).not.toContain(MARK);
  });

  it('changes nothing between keys that operate', () => {
    useAsOperator();
    // The token and the mark of whose it is are what does change.
    const rest = () => everything().split('\n').filter((line) => !/^azito(_ui_token|\.browserScope)=/.test(line)).sort();
    const before = rest();
    setUiToken('azt.client.3.secret');
    applyStorageScope('full');
    expect(rest()).toEqual(before);
  });

  it('keeps what a read-only device has when it is only loaded again', () => {
    becomeReadOnly();
    localStorage.setItem('azito-notifications', 'its own');
    applyStorageScope('read');
    expect(localStorage.getItem('azito-notifications')).toBe('its own');
  });

  it('sweeps again for a tab that was last used with a key that operates', () => {
    becomeReadOnly();
    // Another tab, not loaded again yet, wrote after the sweep.
    localStorage.setItem('azito-notifications', MARK);
    sessionStorage.setItem('azito.browserScope', 'full');
    applyStorageScope('read');
    expect(everything()).not.toContain(MARK);
  });

  it('records which device it was said of, and nothing of the secret', () => {
    becomeReadOnly();
    expect(JSON.parse(localStorage.getItem('azito.browserScope')!)).toEqual({ scope: 'read', key: 'client:7' });
  });

  it('does not take an answer for another key, or for a key issued again, as said of the one in use', () => {
    becomeReadOnly();
    setUiToken('azt.client.8.other');
    expect(confirmedScope()).toBeNull();
    becomeReadOnly();
    setUiToken('azt.client.7.issued-again');
    expect(confirmedScope()).toBeNull();
  });
});

describe('what runs after the sweep', () => {
  it('does not write a debounced draft back, by its timer or on pagehide', () => {
    vi.useFakeTimers();
    useAsOperator();
    writeDraft('session-9', MARK);
    becomeReadOnly();
    window.dispatchEvent(new Event('pagehide'));
    vi.runAllTimers();
    expect(getDraft('session-9').text).toBe(MARK);
    expect(everything()).not.toContain(MARK);
  });

  it('does not write the input history or the paths of a send back, and does not say a draft was saved', () => {
    useAsOperator();
    becomeReadOnly();
    pushHistory(MARK);
    saveSentPaths('session-1', [attachment.path]);
    expect(saveAttachments('session-1', [attachment])).toBe(false);
    expect(saveDraft('session-1', MARK)).toBe(false);
    expect(saveDraft('session-1', '')).toBe(true);
    expect(loadHistory()).toEqual([]);
    expect(loadDraft('session-1')).toBe('');
    expect(everything()).not.toContain(MARK);
  });

  it('neither sends nor writes back a message that was waiting', async () => {
    useAsOperator();
    enqueue(5, MARK, crypto.randomUUID());
    becomeReadOnly();
    const post = vi.fn();
    connectOutbox(5, { post, refused: vi.fn() });
    await Promise.resolve();
    expect(post).not.toHaveBeenCalled();
    expect(enqueue(5, MARK, crypto.randomUUID())).toBe(false);
    expect(everything()).not.toContain(MARK);
  });
});

describe('a key the hub has not spoken of', () => {
  it.each(['ui-token', 'azt.client.9.secret'])('writes what is typed, after a read-only one (%s)', (token) => {
    becomeReadOnly();
    setUiToken(token);
    pushHistory('kept');
    expect(saveDraft('session-1', 'kept')).toBe(true);
    expect(loadHistory()).toEqual(['kept']);
    expect(loadDraft('session-1')).toBe('kept');
    expect(enqueue(1, 'kept', crypto.randomUUID())).toBe(true);
  });
});

describe('countUnsentWork', () => {
  it('counts inputs, also those of no conversation yet, and messages the hub does not have', () => {
    saveDraft('session-1', 'a');
    saveAttachments('session-1', [attachment]);
    saveDraft('new-2', 'b');
    saveDraft('new-thread-4', 'c');
    enqueue(1, 'd', crypto.randomUUID());
    localStorage.setItem('azito:chat-outbox:1:x:y', JSON.stringify({ id: 'y', text: 'e', at: 'x', accepted: true }));
    expect(countUnsentWork()).toEqual({ drafts: 3, queued: 1 });
  });
});

const sources = import.meta.glob<string>(['../**/*.{ts,tsx}', '!../**/*.test.{ts,tsx}', '!../test/**'], { query: '?raw', import: 'default', eager: true });

/** Keys of the calls whose first argument does not say them. A new call of that kind is added here. */
const COMPUTED: Record<string, string[]> = {
  'api/token.ts probe': ['azito_ui_token_probe'],
  'components/ResizablePane.tsx storageKey': [],
  'components/automations/form/draft.ts keyOf(scope)': ['azito.automation.draft.new:1', 'azito.automation.draft.edit:1'],
  'components/chat/draftChoices.ts keyOf(draftKey)': ['azito.transcript.draftChoices.new-thread'],
  'components/chat/newRequest.ts keyOf(draftKey)': ['azito.transcript.newRequest.new-thread'],
  'components/chat/useMoveToChat.ts key': ['azito.moveToChat.skipConfirm', 'azito.moveToChat.permissionMode'],
  'components/frame/next/tabs/tabsStorage.ts storageKey': ['azito.frame.next.tabs', 'azito.frame.next.thread.1'],
  'components/frame/next/tabs/tabsStorage.ts `${storageKey}.broken`': ['azito.frame.next.tabs.broken', 'azito.frame.next.thread.1.broken'],
  'components/threads/useThreadTabs.ts key': ['azito.frame.next.thread.1'],
  'components/threads/workflow/workflowSkipPrDraft.ts keyOf(threadId)': ['azito.workflow.skipPr.1'],
  'components/threads/workflow/batchStart/batchDraft.ts keyOf(threadId)': ['azito.workflow.batch.1'],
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

const constantIn = (source: string, name: string): string | undefined => new RegExp(`const ${name} = '([^']*)'`).exec(source)?.[1];
const constant = (file: string, name: string): string | undefined =>
  constantIn(sources[file], name) ?? Object.values(sources).map((source) => constantIn(source, name)).find((value) => value !== undefined);

/** The arguments of a call whose `(` ends just before `from`. */
function argumentsOf(source: string, from: number): string[] {
  const found: string[] = [];
  let depth = 0;
  let start = from;
  for (let index = from; index < source.length; index++) {
    const char = source[index];
    if ('([{'.includes(char)) depth++;
    else if (depth > 0 && ')]}'.includes(char)) depth--;
    else if (depth === 0 && (char === ',' || char === ')')) {
      found.push(source.slice(start, index).trim());
      if (char === ')') return found.filter((argument) => argument !== '');
      start = index + 1;
    }
  }
  throw new Error('unterminated call');
}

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

const nameOf = (file: string) => file.replace(/^\.\//, 'lib/').replace(/^\.\.\//, '');

interface Write { file: string; argument: string }

const matches = (pattern: RegExp, read: (file: string, source: string, match: RegExpExecArray) => string | undefined): Write[] =>
  Object.entries(sources).flatMap(([file, source]) => [...source.matchAll(pattern)].flatMap((match) => {
    const argument = read(file, source, match as RegExpExecArray);
    return argument === undefined ? [] : [{ file, argument }];
  }));

/** `storage.setItem(key, …)`, and `localStorage[key] = …` or `localStorage.key = …`. */
const directWrites = [
  ...matches(/\.setItem\(/g, (_file, source, match) => argumentsOf(source, match.index + match[0].length)[0]),
  ...matches(/\b(?:localStorage|sessionStorage)(?:\[([^\]]+)\]|\.(\w+))\s*=(?!=)/g, (_file, _source, match) => match[1] ?? `'${match[2]}'`),
];

/** What takes a key to write under, and how a caller gives it. */
const RECEIVERS = ['ActiveWindowsSection', 'ResizablePane', 'loadTabs', 'saveTabs', 'usePaneLayout', 'useTabPersistence'];
const givenKeys = [
  ...matches(/\b\w*[sS]torageKey=(?:\{([^}]+)\}|"([^"]*)")/g, (_file, _source, match) => match[1] ?? `'${match[2]}'`),
  ...matches(/(?<!function )\b(usePaneLayout|useTabPersistence|loadTabs|saveTabs)\(/g, (_file, source, match) => {
    const [key, , , storage] = argumentsOf(source, match.index + match[0].length);
    // With an adapter of its own the key is not written under: the adapter's `setItem` is looked at.
    return key === 'undefined' || (match[1] === 'usePaneLayout' && storage !== undefined && storage !== 'undefined') ? undefined : key;
  }),
];

describe('every key this app writes', () => {
  const unlisted = (writes: Write[]) => writes.flatMap(({ file, argument }) => {
    const keys = COMPUTED[`${nameOf(file)} ${argument}`] ?? keysOf(file, argument);
    if (!keys) return [`${nameOf(file)} ${argument}: say its keys in COMPUTED`];
    return keys.filter((key) => handlingOf(key) === 'unlisted').map((key) => `${nameOf(file)} ${key}`);
  });

  it('is listed as kept, rewritten or forgotten (lib/conversationStorage.ts: a new key has to be one of them)', () => {
    expect(directWrites.length).toBeGreaterThan(30);
    expect(unlisted(directWrites)).toEqual([]);
    expect(givenKeys.length).toBeGreaterThan(1);
    expect(unlisted(givenKeys)).toEqual([]);
  });

  it('is looked for at every caller of what takes a key', () => {
    const taking = Object.values(sources).flatMap((source) =>
      [...source.matchAll(/export (?:default )?function (\w+)\(\s*(?:\{[^}]*?|[^){]*?)\b\w*[sS]torageKey\b/g)].map((match) => match[1]));
    expect(taking.sort()).toEqual(RECEIVERS);
  });

  it('has no entry here for a call that is gone', () => {
    const present = new Set([...directWrites, ...givenKeys].map(({ file, argument }) => `${nameOf(file)} ${argument}`));
    expect(Object.keys(COMPUTED).filter((name) => !present.has(name))).toEqual([]);
  });

  it('is in localStorage or sessionStorage: the only other store holds the terminal background', () => {
    const others = Object.entries(sources).filter(([, source]) => /indexedDB\.open|\bcaches\.\w/.test(source)).map(([file]) => nameOf(file));
    expect(others).toEqual(['lib/imageStore.ts']);
  });
});
