// What the screens do to a remote machine. No machine is needed: the server registered on a port nothing listens on is
// shown, by changed answers, as the machine that offers the operation, and the request never leaves the browser.
import { write, type Write } from '../types';
import { button, confirm } from './common';

/** The list of servers, with the unreachable one given what the operation asks of it. */
const offlineAgent = (more: object) => ({
  'GET /api/servers': (list: unknown) => (list as Array<{ name: string }>).map((server) => (server.name === 'offline-agent' ? { ...server, ...more } : server)),
});

const installed = { installed: true };
const installStatus = (misao: object) => ({
  'GET /api/servers/:name/install-status': { node: installed, aztHarness: installed, agent: { ...installed, versionMatch: true }, misao },
});

export const remoteWrites: Write[] = [
  write('DELETE /api/servers/:name/ssh-fingerprint', 'server-offline-danger', async (ctx) => {
    await button(ctx, 'SSH fingerprint をリセット').click();
    await ctx.page.getByRole('button', { name: /リセット|確認/ }).filter({ visible: true }).last().click();
  }),
  write('POST /api/servers/:name/agent/install', 'server-offline-setup', async (ctx) => {
    await button(ctx, 'インストール').click();
  }, offlineAgent({ sshHost: 'parity@parity.invalid' })),
  write('POST /api/servers/:name/agent/uninstall', 'server-offline-danger', async (ctx) => {
    await button(ctx, /^(削除|サーバーを削除)$/).click();
    await confirm(ctx);
  }, offlineAgent({ hostProfile: { platform: 'win32', arch: 'x64' } })),
  write('POST /api/servers/:name/install-misao', 'server-offline-setup', async (ctx) => {
    await button(ctx, 'misao をインストール').click();
  }, installStatus({ installed: false, installable: true })),
  write('POST /api/servers/:name/install-tmux', 'server-setup', async (ctx) => {
    await button(ctx, /AZITO 提供の tmux を使う|インストール$/).click();
  }, { 'GET /api/servers/:name/install-status': (status: unknown) => ({ ...(status as object), tmux: { installed: false } }) }),
  write('POST /api/servers/:name/isolation/doctor', 'server-offline', async (ctx) => {
    await button(ctx, '隔離を検証').click();
  }, {
    ...offlineAgent({ isolationIntent: true }),
    'GET /api/health': (health: unknown) => ({ ...(health as object), scopedAuthEnabled: true }),
  }),
];
