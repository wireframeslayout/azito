import path from 'node:path';
import type { AddReferenceBody, ThreadReference } from '@azito/contract';
import { redactGitUrlCredentials } from '../../git/redactGitUrlCredentials';
import { urlHasEmbeddedCredentials } from '../../git/urlHasEmbeddedCredentials';
import { ThreadReferenceError } from './ThreadReference';

// What a target is, and when two are the same one. Migration 118 keeps its own copy of the issue / pull request rules.

type Kind = ThreadReference['kind'];
type TargetOf<K extends Kind> = Extract<ThreadReference, { kind: K }>['target'];
export type NormalizedTarget = { [K in Kind]: { kind: K; target: TargetOf<K>; key: string } }[Kind];
type ForgeTarget = Extract<NormalizedTarget, { kind: 'issue' | 'pull_request' }>;

const FORGE_PATH = /^\/([^/]+(?:\/[^/]+)+?)\/(?:-\/)?(issues|pull|merge_requests)\/(\d+)\/?$/;
const ISSUE_REF = /^([\w.-]+(?:\/[\w.-]+)+)#([1-9]\d*)$/;

function invalid(message: string): ThreadReferenceError {
  return new ThreadReferenceError('invalid_target', message);
}

/** An `http` / `https` URL without credentials, or null. */
function parseWebUrl(text: string): URL | null {
  if (!URL.canParse(text) || urlHasEmbeddedCredentials(text)) return null;
  const url = new URL(text);
  return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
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

/** Text that is no link we accept, kept as written (minus any credentials). */
function rawRef(text: string): { ref: string; key: string } {
  const ref = urlHasEmbeddedCredentials(text) ? redactGitUrlCredentials(text) : text;
  return { ref, key: `raw:${ref}` };
}

/** The reference a task's issue gives. Never refuses. */
export function automaticIssueTarget(source: string, sourceRef: string): NormalizedTarget {
  const url = parseWebUrl(sourceRef);
  const fromUrl = url && forgeTarget(url);
  if (fromUrl?.kind === 'issue') return fromUrl;
  const fromRef = source === 'github' || source === 'gitlab' ? issueRefTarget(source, sourceRef) : null;
  if (fromRef) return fromRef;
  const { ref, key } = rawRef(sourceRef);
  return { kind: 'issue', target: { url: null, provider: null, ref }, key };
}

/** The reference a run's pull request gives. Never refuses. */
export function automaticPullRequestTarget(prUrl: string): NormalizedTarget {
  const url = parseWebUrl(prUrl);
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
      return forgeTarget(url) ?? { kind: 'url', target: { url: url.href }, key: url.href };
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
