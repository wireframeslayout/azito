import type { Ctx } from '../types';

export const button = ({ page }: Ctx, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' }).filter({ visible: true }).first();
export const box = ({ page }: Ctx, name: string | RegExp) => page.getByRole('textbox', { name, exact: typeof name === 'string' }).filter({ visible: true }).first();
export const item = ({ page }: Ctx, name: string | RegExp) => page.getByRole('menuitem', { name, exact: typeof name === 'string' }).filter({ visible: true }).first();
/** The confirmation a removal asks for, whatever it is built of. */
export const confirm = async ({ page }: Ctx) => {
  await page.getByRole('button', { name: /^(確認|削除する|削除|はい|OK|アーカイブする|終了|切り離す|スリープ|閉じる|停止)$/ }).filter({ visible: true }).last().click();
};
