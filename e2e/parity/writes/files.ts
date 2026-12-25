// ファイル
import { write, type Write, type Ctx } from '../types';
import { button, confirm, item } from './common';

const file = (ctx: Ctx) => ctx.page.getByRole('treeitem', { name: /notes\.txt/ }).or(ctx.page.getByText('notes.txt', { exact: true })).filter({ visible: true }).first();
const nameIn = async (ctx: Ctx, value: string) => {
  const field = ctx.page.getByRole('textbox').filter({ visible: true }).last();
  await field.fill(value);
  await field.press('Enter');
};

const upload = async (ctx: Ctx) => {
  await button(ctx, '追加').click();
  const [chooser] = await Promise.all([ctx.page.waitForEvent('filechooser'), item(ctx, 'ファイルをアップロード…').click()]);
  await chooser.setFiles({ name: 'parity-upload.txt', mimeType: 'text/plain', buffer: Buffer.from('parity') });
};
/** Nothing of that name is there yet, so the file is sent. */
const UPLOAD_ALLOWED = { 'POST /api/servers/:name/files/upload/check': { maxFileSize: 104857600, conflicts: [], rejected: [] } };

export const fileWrites: Write[] = [
  write('PUT /api/servers/:name/files/content', 'sidebar-ファイル', async (ctx) => {
    await file(ctx).click();
    await ctx.page.locator('.cm-content, .monaco-editor textarea, textarea').filter({ visible: true }).first().click();
    await ctx.page.keyboard.type('x');
    await ctx.page.keyboard.press('Control+s');
  }),
  write('POST /api/servers/:name/files', 'sidebar-ファイル', async (ctx) => {
    await button(ctx, '追加').click();
    await item(ctx, /ファイル/).click();
    await nameIn(ctx, 'parity-new.txt');
  }),
  write('PATCH /api/servers/:name/files', 'sidebar-ファイル', async (ctx) => {
    await file(ctx).click({ button: 'right' });
    await item(ctx, /名前/).click();
    await nameIn(ctx, 'parity-renamed.txt');
  }),
  write('DELETE /api/servers/:name/files', 'sidebar-ファイル', async (ctx) => {
    await file(ctx).click({ button: 'right' });
    await item(ctx, /削除/).click();
    await confirm(ctx);
  }),
  // A file is asked about first (`check`), then sent: one operation, two routes.
  write('POST /api/servers/:name/files/upload/check', 'sidebar-ファイル', upload, UPLOAD_ALLOWED),
  write('POST /api/servers/:name/files/upload', 'sidebar-ファイル', upload, UPLOAD_ALLOWED),
];
