// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { Held, WaitingItem } from './actionTypes';
import type { Draft } from './answerDrafts';
import type { Row } from './listModel';
import { recommendTargets } from './recommend';
import { confirmation } from './testing';

const rowOf = (item: WaitingItem): Row => ({ key: `${item.source}:${item.itemId}`, item, title: item.title, context: null, gone: false });
const empty = { drafts: {}, held: {}, sending: {}, acting: {} };
const held = { state: 'held' } as Held;
const draft = { rev: '0' } as Draft;

describe('what is chosen as recommended', () => {
  it.each<[string, Partial<WaitingItem>, object, number, number]>([
    ['an open confirmation with a recommendation', {}, {}, 1, 0],
    ['what has to be opened', { openFirst: true }, {}, 0, 1],
    ['what cannot be undone', { irreversible: true, openFirst: true }, {}, 0, 1],
    ['what cannot be undone, whatever else it says', { irreversible: true }, {}, 0, 0],
    ['a permission request', { source: 'session_request', openFirst: true, irreversible: true, choices: [] }, {}, 0, 1],
    ['a plan', { source: 'run_decision', openFirst: true, choices: [] }, {}, 0, 1],
    ['an execution approval', { source: 'execution_approval', openFirst: true, irreversible: true, choices: [] }, {}, 0, 1],
    ['a wiki proposal', { source: 'wiki_proposal', choices: [{ id: 'apply', label: 'Apply', recommended: false, answer: {} }] }, {}, 0, 0],
    ['one with something written, on other content too', {}, { drafts: { 'action:1': draft } }, 0, 0],
    ['one with a held or returned answer', {}, { held: { 'action:1': held } }, 0, 0],
    ['one that is being sent', {}, { sending: { 'action:1': 'id' } }, 0, 0],
    ['a to-do', { kind: 'todo' }, {}, 0, 0],
  ])('%s', (_name, item, state, targets, toOpen) => {
    const found = recommendTargets([rowOf(confirmation(1, item))], { ...empty, ...state });
    expect([found.targets.length, found.toOpen]).toEqual([targets, toOpen]);
  });
});
