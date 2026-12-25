// What the screens offer only for misao: a window with no panes, a pane the daemon stopped, and windows nobody registered
// addressed by ref. A private daemon (temporary socket and data) and a hub that talks to it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect } from '@playwright/test';
import { Harness } from '../../fixtures/harness';
import { MisaoDaemon } from '../../fixtures/misaoDaemon';
import { write, type Ctx, type Write } from '../types';
import { button, confirm } from './common';

interface Created { ref: string }

const create = (harness: Harness, name: string) => harness.api<Created>('/servers/local/mux/workspaces', {
  method: 'POST',
  body: JSON.stringify({ name, windowName: 'main', kind: 'misao' }),
});

const emptyIt = (harness: Harness, { ref }: Created) =>
  harness.api(`/servers/local/mux/windows/${encodeURIComponent(ref)}/panes/1`, { method: 'DELETE' });

async function seedMisao(harness: Harness, daemon: MisaoDaemon): Promise<number> {
  const projectId = await harness.createProject('parity-misao');
  await harness.api(`/projects/${projectId}/servers/local`, { method: 'PUT', body: JSON.stringify({ working_directory: harness.dataDir }) });
  // The hub connects to the daemon in its own time: after it starts, and again after the daemon is restarted.
  const connected = (name: string) => expect.poll(() => create(harness, name).then(() => true, () => false), { timeout: 30_000 }).toBe(true);
  await connected('parity-ready');
  const registered = await create(harness, 'parity-registered');
  await harness.registerMisaoWindow(projectId, registered, { label: 'parity-registered-window' });
  await create(harness, 'parity-stopped');
  // What was running is stopped from here on.
  await daemon.restart();
  await connected('parity-ready-again');
  await emptyIt(harness, await create(harness, 'parity-empty'));
  await create(harness, 'parity-live');
  return projectId;
}

export async function startMisaoHub(repoRoot: string | undefined): Promise<{ harness: Harness; projectId: number; stop(): Promise<void> }> {
  // The daemon's panes are shells: an empty home, so nothing of whoever runs this is read or written.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'azm-home-'));
  const daemon = await MisaoDaemon.start({ home });
  let projectId = 0;
  let harness: Harness | undefined;
  const stop = async () => {
    await harness?.stop();
    await daemon.stop();
    fs.rmSync(home, { recursive: true, force: true });
  };
  try {
    harness = await Harness.start({ repoRoot, ownHome: true, misaoSocket: daemon.socketPath });
    projectId = await seedMisao(harness, daemon);
  } catch (err) {
    await stop();
    throw err;
  }
  return { harness, projectId, stop };
}

/** The list of sessions and windows of the server's page. */
const windowTree = async ({ page }: Ctx) => {
  await page.getByRole('button', { name: /parity-/ }).filter({ visible: true }).first().click();
  await page.getByText(/SESSIONS/i).waitFor();
};
/** The first element of the tree that follows the row of the named session. */
const inSession = (ctx: Ctx, session: string, what: string) =>
  ctx.page.getByText(session, { exact: true }).filter({ visible: true }).last().locator(`xpath=following::${what}[1]`);
const ENDED_PANE = 'button[starts-with(@aria-label, "ペイン ")]';

/** A session nobody registered, added to the project from the workspace: its first window opens in a tab by ref. */
const addSession = async (ctx: Ctx) => {
  const dialog = ctx.page.getByRole('dialog');
  await dialog.getByRole('tab', { name: 'misao' }).click();
  await dialog.getByText('詳細: 既存ウィンドウをインポート').click();
  await dialog.getByRole('button', { name: /^セッション/ }).click();
  const select = dialog.locator('select', { has: ctx.page.locator('option', { hasText: 'parity-live' }) });
  const value = await select.locator('option', { hasText: 'parity-live' }).getAttribute('value');
  await select.selectOption(value);
  await dialog.getByRole('button', { name: /すべて/ }).click();
};

export const misaoWrites: Write[] = [
  write('POST /api/servers/:name/mux/windows/:ref/kill', 'server-windows', async (ctx) => {
    await windowTree(ctx);
    await inSession(ctx, 'parity-empty', 'button[normalize-space()="ウィンドウを削除"]').click();
    await confirm(ctx);
  }),
  write('POST /api/servers/:name/mux/windows/:ref/panes/open', 'server-windows', async (ctx) => {
    await windowTree(ctx);
    await inSession(ctx, 'parity-empty', 'button[normalize-space()="ペインを開く"]').click();
    await button(ctx, 'ペインを開く').click();
    await button(ctx, '開く').click();
  }),
  write('DELETE /api/servers/:name/mux/windows/:ref/panes/:ordinal', 'server-windows', async (ctx) => {
    await windowTree(ctx);
    await inSession(ctx, 'parity-stopped', ENDED_PANE).click();
    await confirm(ctx);
  }),
  write('DELETE /api/windows/:id/panes/:ordinal', 'server-windows', async (ctx) => {
    await windowTree(ctx);
    await inSession(ctx, 'parity-registered', ENDED_PANE).click();
    await confirm(ctx);
  }),
  write('POST /api/projects/:id/windows/session', 'add-window', addSession),
];
