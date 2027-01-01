import { isSupportedProvider, buildIssueUrl as buildIssueUrlForProvider } from './gitProvider';

/** An issue by its URL, as a sub-thread made from an issue holds it: the host is part of which issue it is. */
const ISSUE_URL_RE = /^https?:\/\/[^/]+\/(.+?)\/([^/]+)(?:\/-)?\/issues\/([1-9]\d*)\/?$/;

export function parseSourceRef(sourceRef: string): { owner: string; repo: string; number: number } | null {
  const url = ISSUE_URL_RE.exec(sourceRef);
  if (url) return { owner: url[1], repo: url[2], number: Number(url[3]) };

  const hashIdx = sourceRef.indexOf('#');
  if (hashIdx < 0) return null;

  const num = parseInt(sourceRef.slice(hashIdx + 1), 10);
  if (!Number.isFinite(num) || num <= 0) return null;

  const left = sourceRef.slice(0, hashIdx);
  const lastSlash = left.lastIndexOf('/');
  if (lastSlash < 1) return null;

  const owner = left.slice(0, lastSlash);
  const repo = left.slice(lastSlash + 1);
  if (!owner || !repo) return null;

  return { owner, repo, number: num };
}

/** What two ways of writing one issue share, `owner/repo#12` and its URL: to find a task by its issue. */
export function issueRefKey(sourceRef: string): string {
  const parsed = parseSourceRef(sourceRef);
  return (parsed ? `${parsed.owner}/${parsed.repo}#${parsed.number}` : sourceRef).toLowerCase();
}

export function buildIssueUrl(source: string, sourceRef: string, repoUrl?: string | null): string | null {
  const parsed = parseSourceRef(sourceRef);
  if (!parsed || !isSupportedProvider(source)) return null;
  if (ISSUE_URL_RE.test(sourceRef)) return sourceRef;

  return buildIssueUrlForProvider(source, parsed.owner, parsed.repo, parsed.number, repoUrl);
}
