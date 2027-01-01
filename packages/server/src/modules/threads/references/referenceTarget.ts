import path from 'node:path';
import type { AddReferenceBody, ThreadReference } from '@azito/contract';
import { ThreadReferenceError } from './ThreadReference';

// What a target is, and when two are the same one. Migration 118 keeps its own copy of the issue / pull request rules.

type Kind = ThreadReference['kind'];
type TargetOf<K extends Kind> = Extract<ThreadReference, { kind: K }>['target'];
export type NormalizedTarget = { [K in Kind]: { kind: K; target: TargetOf<K>; key: string } }[Kind];
type ForgeTarget = Extract<NormalizedTarget, { kind: 'issue' | 'pull_request' }>;

/** An issue, or a pull request with the pages inside it. */
const FORGE_PATH =
  /^\/([^/]+(?:\/[^/]+)+?)\/(?:-\/)?(issues|pull|merge_requests)\/(\d+)(?:(?<=\/pull\/\d+)\/(?:files|commits|checks)|(?<=\/merge_requests\/\d+)\/(?:diffs|commits|pipelines))?\/?$/;
const ISSUE_REF = /^([\w.-]+(?:\/[\w.-]+)+)#([1-9]\d*)$/;

function invalid(message: string): ThreadReferenceError {
  return new ThreadReferenceError('invalid_target', message);
}

// `new URL` repairs what it reads (`https:/u:p@host`, a tab inside the scheme), so what a URL is and whether it carries
// credentials is asked of its result, never of the text.

function isWeb(url: URL): boolean {
  return url.protocol === 'http:' || url.protocol === 'https:';
}

/** On the web a user name alone may be a token; elsewhere (`ssh://git@host`) only a password is a secret. */
function hasCredentials(url: URL): boolean {
  return url.password !== '' || (isWeb(url) && url.username !== '');
}

/** Drops the credentials, and the query and the fragment, which may carry one too. */
function redact(url: URL): void {
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = '';
}

/** A URL a person gave: `http` / `https` without credentials, or null. */
function parseWebUrl(text: string): URL | null {
  if (!URL.canParse(text)) return null;
  const url = new URL(text);
  return isWeb(url) && !hasCredentials(url) ? url : null;
}

/** Text the task or a run holds: its web URL, if it is one, with any credentials taken out. */
function readStoredUrl(text: string): URL | null {
  if (!URL.canParse(text)) return null;
  const url = new URL(text);
  if (!isWeb(url)) return null;
  if (hasCredentials(url)) redact(url);
  return url;
}

/** The issue or pull request a URL points at, or null for any other URL. */
function forgeTarget(url: URL): ForgeTarget | null {
  const match = FORGE_PATH.exec(url.pathname);
  if (!match) return null;
  const [, repo, type, digits] = match;
  const number = Number(digits);
  if (!Number.isSafeInteger(number) || number === 0) return null;
  const ref = `${repo}#${number}`;
  const key = `${url.host}/${ref}`.toLowerCase();
  if (type !== 'issues') return { kind: 'pull_request', target: { url: url.href, ref }, key };
  const provider = url.host === 'github.com' ? 'github' : url.host === 'gitlab.com' ? 'gitlab' : null;
  return { kind: 'issue', target: { url: url.href, provider, ref }, key };
}

/** `owner/repo#12`. A GitLab ref does not say its host, so it has no URL and a key of its own. */
function issueRefTarget(provider: 'github' | 'gitlab', ref: string): NormalizedTarget | null {
  const match = ISSUE_REF.exec(ref);
  if (!match) return null;
  if (provider === 'gitlab') return { kind: 'issue', target: { url: null, provider, ref }, key: `gitlab:${ref}`.toLowerCase() };
  const [, repo, number] = match;
  const url = `https://github.com/${repo}/issues/${number}`;
  return { kind: 'issue', target: { url, provider, ref }, key: `github.com/${ref}`.toLowerCase() };
}

/** Text that is no link we know, kept as written unless it is a URL with credentials. */
function rawRef(text: string): { ref: string; key: string } {
  let ref = text;
  if (URL.canParse(text)) {
    const url = new URL(text);
    if (hasCredentials(url)) {
      redact(url);
      ref = url.href;
    }
  }
  return { ref, key: `raw:${ref}` };
}

/** The reference a task's issue gives. Never refuses. */
export function automaticIssueTarget(source: string, sourceRef: string): NormalizedTarget {
  const url = readStoredUrl(sourceRef);
  const fromUrl = url && forgeTarget(url);
  if (fromUrl?.kind === 'issue') return fromUrl;
  const fromRef = source === 'github' || source === 'gitlab' ? issueRefTarget(source, sourceRef) : null;
  if (fromRef) return fromRef;
  const { ref, key } = rawRef(sourceRef);
  return { kind: 'issue', target: { url: null, provider: null, ref }, key };
}

/** The reference a run's pull request gives. Never refuses. */
export function automaticPullRequestTarget(prUrl: string): NormalizedTarget {
  const url = readStoredUrl(prUrl);
  const fromUrl = url && forgeTarget(url);
  if (fromUrl?.kind === 'pull_request') return fromUrl;
  const { ref, key } = rawRef(prUrl);
  return { kind: 'pull_request', target: { url: null, ref }, key };
}

function requireWebUrl(text: string): URL {
  const url = parseWebUrl(text);
  if (!url) throw invalid('The URL must be http or https, without a user name or password');
  return url;
}

function requireForgeUrl(kind: 'issue' | 'pull_request', text: string): NormalizedTarget {
  const target = forgeTarget(requireWebUrl(text));
  if (target?.kind !== kind) throw invalid(`The URL is not the URL of ${kind === 'issue' ? 'an issue' : 'a pull request'}`);
  return target;
}

/**
 * Whether a URL added as a plain URL is an issue or a pull request. On a host we do not know, a query without GitLab's `/-/`
 * may tell pages apart (`/a/b/issues/1?page=x`), so such a URL stays a URL.
 */
function forgeTargetOfPage(url: URL): ForgeTarget | null {
  const isKnownForge = url.host === 'github.com' || url.host === 'gitlab.com' || url.pathname.includes('/-/');
  return isKnownForge || url.search === '' ? forgeTarget(url) : null;
}

/**
 * The reference a new thread takes for the issue it is started from: an issue where the URL or the ref can be read as one,
 * else the URL as it is (a host's page this hub does not know as an issue).
 */
export function issueReferenceOf(input: { provider?: 'github' | 'gitlab'; ref?: string; url?: string; title: string }): AddReferenceBody {
  const { title } = input;
  if (input.url === undefined) return { kind: 'issue', target: { provider: input.provider!, ref: input.ref! }, title };
  const url = parseWebUrl(input.url);
  const isIssue = url !== null && forgeTarget(url)?.kind === 'issue';
  return { kind: isIssue ? 'issue' : 'url', target: { url: input.url }, title };
}

/**
 * The issue at `text`, or null when it is not the URL of one. `key` is the same for the same issue however its URL is
 * written: host, repository and number.
 */
export function issueAt(text: string): { host: string; repository: string; key: string } | null {
  const url = parseWebUrl(text);
  const target = url && forgeTarget(url);
  if (!url || target?.kind !== 'issue') return null;
  return { host: url.host, repository: target.target.ref.slice(0, target.target.ref.lastIndexOf('#')), key: target.key };
}

/** The keys under which a reference to the issue at `text` may have been written. */
export function issueLookupKeys(text: string): { issue: string[]; url: string } {
  const url = requireWebUrl(text);
  const target = forgeTarget(url);
  if (target?.kind !== 'issue') return { issue: [], url: url.href };
  // A ref of gitlab.com that came without its URL (a task's issue) has a key of its own.
  const ofRef = target.target.provider === 'gitlab' ? [`gitlab:${target.target.ref}`.toLowerCase()] : [];
  return { issue: [target.key, ...ofRef], url: url.href };
}

/** A target a person or a conversation gave. */
export function normalizeTarget(input: AddReferenceBody): NormalizedTarget {
  switch (input.kind) {
    case 'issue': {
      if ('url' in input.target) return requireForgeUrl('issue', input.target.url);
      const target = issueRefTarget(input.target.provider, input.target.ref);
      if (!target) throw invalid('An issue ref is written as owner/repo#12');
      return target;
    }
    case 'pull_request':
      return requireForgeUrl('pull_request', input.target.url);
    case 'url': {
      const url = requireWebUrl(input.target.url);
      return forgeTargetOfPage(url) ?? { kind: 'url', target: { url: url.href }, key: url.href };
    }
    case 'file': {
      const { projectId, serverName, path: filePath } = input.target;
      if (!path.posix.isAbsolute(filePath) && !path.win32.isAbsolute(filePath)) throw invalid('The file path must be absolute');
      return { kind: 'file', target: input.target, key: JSON.stringify([projectId, serverName, filePath]) };
    }
    case 'storage':
      return { kind: 'storage', target: input.target, key: JSON.stringify([input.target.projectId, input.target.key]) };
    case 'wiki':
      return { kind: 'wiki', target: input.target, key: JSON.stringify([input.target.projectId, input.target.pageId]) };
    case 'thread':
      return { kind: 'thread', target: input.target, key: String(input.target.threadId) };
    case 'window':
      return { kind: 'window', target: input.target, key: String(input.target.number) };
  }
}
