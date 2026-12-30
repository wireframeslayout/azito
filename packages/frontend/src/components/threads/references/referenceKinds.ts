// Everything that differs between the kinds of reference. The activity and the tab of references both read it.

import type { ThreadReference } from '@azito/contract';
import type { TabData } from '../../frame/next/tabs/tabTypes';
import { storageRelativeKey } from '../../files/storageKey';
import type { IconName } from '../../ui/Icon';

export type ReferenceKind = ThreadReference['kind'];
type Of<K extends ReferenceKind> = Extract<ThreadReference, { kind: K }>;

/** What pressing a row does: a page outside, something in AZITO, why it cannot be opened, or nothing to open. */
export type RowTarget = { href: string } | { run: () => void } | { reason: string } | null;

export type ReferenceReason = 'wiki' | 'url' | 'storage';

/** How the screen around a reference opens what it points at. */
export interface ReferenceOpening {
  web(url: string | null): RowTarget;
  file(data: TabData['file']): RowTarget;
  storageFile(data: TabData['storage-file']): RowTarget;
  thread(threadId: number, title: string): RowTarget;
  /** A conversation or a terminal window, by its `W-` number. */
  window(number: number): RowTarget;
  reason(reason: ReferenceReason): RowTarget;
}

interface KindSpec<K extends ReferenceKind> {
  icon: IconName;
  /** What a reference without a title is called. */
  name(target: Of<K>['target']): string;
  open(reference: Of<K>, opening: ReferenceOpening): RowTarget;
}

export const isWebUrl = (url: string): boolean => /^https?:\/\//i.test(url);
const baseName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

function hostAndPath(url: string): string {
  if (!URL.canParse(url)) return url;
  const { host, pathname } = new URL(url);
  return pathname === '/' ? host : `${host}${pathname}`;
}

function storageTarget({ projectId, key }: Of<'storage'>['target'], opening: ReferenceOpening): RowTarget {
  let filename: string;
  try {
    filename = storageRelativeKey(projectId, key);
  } catch {
    // The hub keeps a key as it was given: one of another project's folder cannot be shown.
    return opening.reason('storage');
  }
  return opening.storageFile({ projectId, filename, originalName: baseName(filename) });
}

const KINDS: { [K in ReferenceKind]: KindSpec<K> } = {
  issue: { icon: 'circle-check', name: (target) => target.ref, open: (entry, opening) => opening.web(entry.target.url) },
  pull_request: { icon: 'merge', name: (target) => target.ref, open: (entry, opening) => opening.web(entry.target.url) },
  file: { icon: 'file', name: (target) => baseName(target.path), open: (entry, opening) => opening.file(entry.target) },
  storage: { icon: 'storage', name: (target) => baseName(target.key), open: (entry, opening) => storageTarget(entry.target, opening) },
  wiki: { icon: 'file-text', name: (target) => target.pageId, open: (_entry, opening) => opening.reason('wiki') },
  thread: { icon: 'transcript', name: (target) => `#${target.threadId}`, open: (entry, opening) => opening.thread(entry.target.threadId, entry.title) },
  window: { icon: 'windows', name: (target) => `W-${target.number}`, open: (entry, opening) => opening.window(entry.target.number) },
  url: { icon: 'link', name: (target) => hostAndPath(target.url), open: (entry, opening) => opening.web(entry.target.url) },
};

/** False for a kind a newer hub has and this screen does not. */
export function isKnownKind(reference: ThreadReference): boolean {
  return Object.prototype.hasOwnProperty.call(KINDS, reference.kind);
}

const specOf = (reference: ThreadReference) => KINDS[reference.kind] as unknown as KindSpec<ReferenceKind>;

export const referenceIcon = (reference: ThreadReference): IconName => specOf(reference).icon;

export const referenceName = (reference: ThreadReference): string => reference.title || specOf(reference).name(reference.target as never);

export const openReference = (reference: ThreadReference, opening: ReferenceOpening): RowTarget =>
  specOf(reference).open(reference as never, opening);
