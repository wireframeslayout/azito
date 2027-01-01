// A GitHub Enterprise instance on this machine, as far as the automations ask it: one private repository and its issues.
import http from 'node:http';

export interface FakeGitHub {
  /** The URL the repository is registered by. */
  url: string;
  stop(): Promise<void>;
}

export async function startFakeGitHub(titles: string[]): Promise<FakeGitHub> {
  const issues = titles.map((title, index) => ({
    number: index + 1,
    title,
    body: `What is asked in issue ${index + 1}.`,
    state: 'open',
    labels: [{ name: 'auto', color: '000000' }],
    user: { login: 'someone', id: 100, type: 'User' },
    performed_via_github_app: null,
    created_at: `2027-01-0${index + 1}T00:00:00Z`,
    updated_at: `2027-01-0${index + 1}T00:00:00Z`,
    html_url: `http://127.0.0.1/o/r/issues/${index + 1}`,
  }));
  const server = http.createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
    const number = /^\/api\/v3\/repos\/o\/r\/issues\/(\d+)$/.exec(path)?.[1];
    const body = path === '/api/v3/repos/o/r' ? { private: true, visibility: 'private', default_branch: 'main' }
      : path === '/api/v3/repos/o/r/issues' ? issues
        : issues.find((issue) => String(issue.number) === number);
    response.writeHead(body ? 200 : 404, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(body ?? { message: 'Not Found' }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}/o/r.git`,
    stop: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
