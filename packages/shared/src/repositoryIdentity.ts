const DEFAULT_PORT_BY_SCHEME: Record<string, string> = {
  https: '443',
  http: '80',
  ssh: '22',
};

/**
 * Normalizes a git remote URL to a comparable identity string, used to
 * detect "is this the same repository" (dedup on discovery, already-
 * registered checks). Deliberately conservative: only syntax known to be
 * equivalent is folded together.
 *
 * - Hostname is lowercased (DNS names are case-insensitive).
 * - The path is NOT lowercased — most git hosting is case-sensitive for the
 *   owner/repo path (`Owner/Repo` and `owner/repo` can be different repos).
 * - A non-default port is preserved (`host:2222/path` is a different
 *   service from `host/path`); a default port for the URL's scheme
 *   (443/https, 80/http, 22/ssh) is dropped since it's equivalent to
 *   omitting it.
 * - A trailing `.git` suffix and trailing slash are stripped (both are
 *   syntactically equivalent forms of the same remote).
 * - The scheme is preserved in the identity for general hosts:
 *   `http://host/repo`, `https://host/repo` and `ssh://host/repo` are
 *   different services on a self-hosted target and must not be treated as
 *   the same repository (Issue #19 third-party review round 2, Important
 *   finding 3 — the previous version dropped the scheme unconditionally,
 *   which could cause a legitimate distinct repository to be reported as
 *   "already registered" and excluded from bulk registration). Cross-
 *   protocol unification (https/ssh pointing at the same repo) is applied
 *   only for hosts that are known to be a single hosting service reachable
 *   over multiple protocols — `github.com` and `gitlab.com` (exact
 *   hostname match only) — never as a general rule. Self-hosted GitLab
 *   instances (e.g. `gitlab.example.com`) are NOT in this set, so they
 *   keep the scheme-preserving behavior above: AZITO cannot assume a
 *   self-hosted install answers on every protocol the same way a managed
 *   SaaS host does (Issue #19 third-party review round 3, Important
 *   finding 2 — `gitlab.com` was missing from this list even though
 *   GitLab is a first-class provider, so `https://gitlab.com/...` and
 *   `git@gitlab.com:...` for the same repo were treated as different
 *   identities and could be double-registered during bulk discovery).
 *
 * Issue #19 third-party review, Important finding 4: the previous
 * implementation lowercased the entire URL and unconditionally dropped the
 * port, which could equate genuinely distinct repositories (different case
 * paths on a case-sensitive host, or different services on different
 * ports).
 */
const KNOWN_CROSS_PROTOCOL_HOSTS = new Set(['github.com', 'gitlab.com']);

function isKnownCrossProtocolHost(host: string): boolean {
  return KNOWN_CROSS_PROTOCOL_HOSTS.has(host);
}

export function normalizeRemoteUrl(url: string): string {
  const trimmed = url.trim();

  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
      const host = parsed.hostname.toLowerCase();
      const defaultPort = DEFAULT_PORT_BY_SCHEME[scheme];
      const port = parsed.port && parsed.port !== defaultPort ? `:${parsed.port}` : '';
      const path = parsed.pathname
        .replace(/^\/+/, '')
        .replace(/\.git$/, '')
        .replace(/\/+$/, '');
      const schemePrefix = isKnownCrossProtocolHost(host) ? '' : `${scheme}://`;
      return `${schemePrefix}${host}${port}/${path}`;
    } catch {
      // Not a valid WHATWG URL despite the scheme prefix — fall through to
      // the scp-like/plain handling below rather than guessing.
    }
  }

  // scp-like syntax: `[user@]host:path` (e.g. `git@github.com:owner/repo.git`).
  // This form is always ssh, so it is folded into the `ssh://` identity for
  // general hosts (so it compares equal to an explicit `ssh://host/path`
  // remote pointing at the same place), while known cross-protocol hosts
  // drop the prefix entirely as above.
  const scpMatch = trimmed.match(/^(?:[a-zA-Z0-9_.-]+@)?([a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?):(.+)$/);
  if (scpMatch) {
    const [, rawHost, rawPath] = scpMatch;
    const host = rawHost.toLowerCase();
    const path = rawPath.replace(/\.git$/, '').replace(/\/+$/, '').replace(/^\/+/, '');
    const schemePrefix = isKnownCrossProtocolHost(host) ? '' : 'ssh://';
    return `${schemePrefix}${host}/${path}`;
  }

  return trimmed;
}

export interface RepositoryIdentity {
  url: string;
  provider: string;
  owner: string | null;
  repoName: string | null;
}

/**
 * Whether a change makes a repository point at another target, so that a saved credential must not go with it: another
 * remote, kind, owner or name, or the same host over plain HTTP. The hub drops the token by this, and the screen says so
 * by this.
 */
export function repositoryIdentityChanged(before: RepositoryIdentity, after: RepositoryIdentity): boolean {
  const isPlain = (url: string) => /^http:\/\//i.test(url.trim());
  const name = (value: string | null) => (value ?? '').trim();
  return normalizeRemoteUrl(before.url) !== normalizeRemoteUrl(after.url)
    || (isPlain(after.url) && !isPlain(before.url))
    || before.provider !== after.provider
    || name(before.owner) !== name(after.owner)
    || name(before.repoName) !== name(after.repoName);
}
