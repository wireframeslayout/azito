// A GitHub Enterprise instance on this machine, as far as the hub asks it: one private repository, its issues and its pull
// requests.
import { execFileSync } from 'node:child_process';
import http from 'node:http';

export interface FakeGitHub {
  /** The URL the repository is registered by. */
  url: string;
  /** What was asked to be opened as a pull request, as it was sent. */
  pulls: Array<{ head: string; base: string; title: string; body: string }>;
  stop(): Promise<void>;
}

/** `origin`: the repository on disk that is pushed to, which the branches are read from. */
export async function startFakeGitHub(asked: Array<string | { title: string; body: string }>, pushedTo?: string): Promise<FakeGitHub> {
  let origin = '';
  const issues = () => asked.map((each, index) => ({
    number: index + 1,
    title: typeof each === 'string' ? each : each.title,
    body: typeof each === 'string' ? `What is asked in issue ${index + 1}.` : each.body,
    state: 'open',
    labels: [{ name: 'auto', color: '000000' }],
    user: { login: 'someone', id: 100, type: 'User' },
    performed_via_github_app: null,
    created_at: `2027-01-0${index + 1}T00:00:00Z`,
    updated_at: `2027-01-0${index + 1}T00:00:00Z`,
    html_url: `${origin}/o/r/issues/${index + 1}`,
  }));
  const pulls: FakeGitHub['pulls'] = [];
  const pullOf = ({ head, base, title }: FakeGitHub['pulls'][number], index: number) => ({
    number: asked.length + index + 1, title, state: 'open', html_url: `${origin}/o/r/pull/${asked.length + index + 1}`,
    head: { ref: head, repo: { id: 1 } }, base: { ref: base, repo: { id: 1 } },
  });
  const answer = (method: string, url: URL, body: string): object | undefined => {
    if (url.pathname === '/api/v3/repos/o/r') return { private: true, visibility: 'private', default_branch: 'main' };
    if (url.pathname === '/api/v3/repos/o/r/issues') return issues();
    if (url.pathname === '/api/v3/repos/o/r/pulls') {
      if (method === 'POST') {
        pulls.push(JSON.parse(body) as FakeGitHub['pulls'][number]);
        return pullOf(pulls.at(-1)!, pulls.length - 1);
      }
      const head = url.searchParams.get('head')?.replace(/^o:/, '');
      return pulls.flatMap((pull, index) => (pull.head === head ? [pullOf(pull, index)] : []));
    }
    const branch = /^\/api\/v3\/repos\/o\/r\/branches\/(.+)$/.exec(url.pathname)?.[1];
    if (branch !== undefined && pushedTo !== undefined) {
      const ref = `refs/heads/${decodeURIComponent(branch)}`;
      return { commit: { sha: execFileSync('git', ['-C', pushedTo, 'rev-parse', ref], { encoding: 'utf8' }).trim() } };
    }
    const number = /^\/api\/v3\/repos\/o\/r\/issues\/(\d+)$/.exec(url.pathname)?.[1];
    return issues().find((issue) => String(issue.number) === number);
  };
  const server = http.createServer((request, response) => {
    let sent = '';
    request.on('data', (chunk) => { sent += chunk; });
    request.on('end', () => {
      const body = answer(request.method ?? 'GET', new URL(request.url ?? '/', origin), sent);
      response.writeHead(body ? 200 : 404, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(body ?? { message: 'Not Found' }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  origin = `http://127.0.0.1:${port}`;
  return {
    url: `${origin}/o/r.git`,
    pulls,
    stop: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
