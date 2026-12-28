// チャット (P0639, P0662–P0705)
import fs from 'node:fs';
import { expect } from '@playwright/test';
import { openChat } from '../screens';
import { READY_SCREEN } from '../seed';
import { behavior, presence, see, type Check, type Ctx } from '../types';

const log = ({ page }: Ctx) => page.getByRole('region', { name: '会話ログ' });
const input = ({ page }: Ctx) => page.getByRole('combobox', { name: 'プロンプトを入力…' });
const button = ({ page }: Ctx, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
const tools = (ctx: Ctx) => log(ctx).locator('.tool-run > summary').filter({ hasText: /3 件の操作|ツール 3 件/ });

/** The style is chosen on the screen, as a user does (the base still has the style switcher). */
const choose = async (ctx: Ctx, style: string) => {
  await button(ctx, 'トランスクリプトの表示スタイル').click();
  await ctx.page.getByRole('menuitemradio', { name: style }).or(ctx.page.getByRole('menuitem', { name: style })).or(ctx.page.getByRole('option', { name: style }))
    .or(ctx.page.getByRole('radio', { name: style })).or(button(ctx, style)).first().click();
};

/** A prompt just given: the agent is working (the sign of it fades a while after the last entry). */
const working = async (ctx: Ctx) => {
  const line = { uuid: `ask-${Date.now()}`, type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: 'もう一度お願いします' } };
  fs.appendFileSync(ctx.seed.chat.filePath, `${JSON.stringify(line)}\n`);
  await see(button(ctx, '停止'));
};

export const chatChecks: Check[] = [
  behavior('P0639', 'm-chat', async (ctx) => {
    for (const name of ['端末', 'チャット']) {
      await ctx.page.getByRole('tab', { name }).click();
      await expect(ctx.page.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true');
    }
  }),
  // A task window whose agent has written no conversation yet.
  presence('P0663', 'm-task', async (ctx) => {
    await see(ctx.page.getByRole('heading', { name: 'まだ会話がありません' }));
    await see(input(ctx));
  }),
  behavior('P0662', 'chat', async (ctx) => { await see(log(ctx).getByText('見本の依頼です')); }),
  presence('P0671', 'chat', async (ctx) => { await see(log(ctx).getByText(/\d+月\d+日/)); }),
  presence('P0672', 'chat', async (ctx) => {
    if (ctx.side === 'base') {
      for (const value of [/あなた/, /CLAUDE/, /claude-parity/, /\d\d:\d\d/]) await see(log(ctx).getByText(value));
      return;
    }
    // The bubbles draw the speaker for a screen reader and put time and model once at the end of the group.
    await see(log(ctx).locator('.thread-meta').filter({ hasText: /claude-parity/ }).filter({ hasText: /\d\d:\d\d/ }));
    await expect(log(ctx).getByText(/あなた/).first()).toBeAttached();
    await expect(log(ctx).getByText(/CLAUDE/).first()).toBeAttached();
  }),
  behavior('P0673', 'chat', async (ctx) => {
    await see(log(ctx).getByRole('heading', { name: '見出し' }));
    await see(log(ctx).locator('pre code').filter({ hasText: 'const a = 1;' }));
  }),
  behavior('P0674', 'chat', async (ctx) => {
    await log(ctx).getByText(/思考 \d+秒/).first().click();
    await see(log(ctx).getByText('見本の思考'));
  }),
  behavior('P0675', 'chat', async (ctx) => {
    await tools(ctx).click();
    await log(ctx).locator('summary').filter({ hasText: 'Bash' }).first().click();
    await see(log(ctx).getByText(/ls -la/));
    await see(log(ctx).getByText('✗'));
  }),
  behavior('P0676', 'chat', async (ctx) => {
    const summary = tools(ctx);
    await see(summary);
    const text = await summary.textContent();
    if (text?.includes('3 件の操作')) {
      await expect(summary).toContainText('読み取り 1、検索 1、実行 1');
    } else {
      await expect(summary).toContainText('ツール 3 件');
    }
    await expect(summary).toContainText('失敗 1 件');
    await summary.click();
    await see(log(ctx).getByText('Glob', { exact: true }));
  }),
  presence('P0677', 'chat', async (ctx) => {
    await see(log(ctx).getByText('/model'));
    await see(log(ctx).getByText(/中断しました/));
  }),
  presence('P0678', 'chat', async (ctx) => {
    await see(log(ctx).getByText('見本の質問'));
    await see(log(ctx).getByText('はい'));
  }),
  presence('P0680', 'm-chat', async (ctx) => {
    if (ctx.side === 'base') {
      await choose(ctx, 'バブル');
      await see(log(ctx).getByText('見本の依頼です'));
      await see(log(ctx).getByText('見本の返事です。'));
      return;
    }
    await see(log(ctx).locator('.thread-group.is-user .thread-bubble').filter({ hasText: '見本の依頼です' }));
    await see(log(ctx).locator('.thread-answer').filter({ hasText: '見本の返事です。' }));
  }),
  presence('P0684', 'chat', async (ctx) => {
    await working(ctx);
    await see(ctx.page.getByText(/(思考中|実行中)… ?\d+s/));
  }),
  behavior('P0685', 'chat', async (ctx) => {
    await working(ctx);
    const before = ctx.seed.chat.readInput().length;
    await button(ctx, '停止').click();
    await expect.poll(() => ctx.seed.chat.readInput().slice(before)).toMatch(/[\x1b\x03]/);
  }),
  behavior('P0686', 'chat', async (ctx) => {
    await working(ctx);
    await button(ctx, '停止').click({ button: 'right' });
    await see(ctx.page.getByText('Esc を送信'));
    await see(ctx.page.getByText('Ctrl+C を送信'));
  }),
  behavior('P0689', 'chat', async (ctx) => {
    ctx.seed.chat.showScreen('busy');
    await ctx.page.waitForTimeout(1500);
    await input(ctx).fill('parity-refused');
    await input(ctx).press('Control+Enter');
    await see(ctx.page.getByRole('alert').filter({ hasText: /入力待ち|できません/ }));
    await expect(input(ctx)).toHaveValue('parity-refused');
    await expect(log(ctx).getByText('parity-refused')).toHaveCount(0);
  }),
  behavior('P0687', 'chat', async (ctx) => {
    ctx.seed.chat.showScreen(READY_SCREEN);
    await ctx.page.waitForTimeout(1500);
    await input(ctx).fill('parity-send');
    await input(ctx).press('Enter');
    await expect(input(ctx)).toHaveValue(/parity-send\n/);
    await input(ctx).press('Control+Enter');
    await expect.poll(() => ctx.seed.chat.readInput()).toContain('parity-send');
  }),
  behavior('P0688', 'chat', async (ctx) => {
    const height = async () => (await input(ctx).boundingBox())!.height;
    const before = await height();
    await input(ctx).fill('1\n2\n3\n4');
    expect(await height()).toBeGreaterThan(before);
    await input(ctx).fill('1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n11\n12');
    expect(await height()).toBeLessThanOrEqual(125);
  }),
  behavior('P0692', 'chat', async (ctx) => {
    await input(ctx).fill('書きかけの文');
    await ctx.page.waitForTimeout(1000);
    await ctx.page.reload();
    await openChat(ctx);
    await expect(input(ctx)).toHaveValue('書きかけの文');
    await see(ctx.page.getByText('下書きを復元しました'));
  }),
  behavior('P0693', 'chat', async (ctx) => {
    await input(ctx).focus();
    await input(ctx).press('ArrowUp');
    await expect(input(ctx)).toHaveValue(/\S/);
  }),
  behavior('P0694', 'chat', async (ctx) => {
    await button(ctx, '過去のプロンプト').click();
    await ctx.page.getByRole('button', { name: /見本の依頼です/ }).or(ctx.page.getByRole('option', { name: /見本の依頼です/ })).or(ctx.page.getByRole('menuitem', { name: /見本の依頼です/ })).first().click();
    await expect(input(ctx)).toHaveValue('見本の依頼です');
  }),
  behavior('P0695', 'chat', async (ctx) => {
    await input(ctx).fill('/');
    const palette = ctx.page.getByRole('region', { name: '入力の候補' });
    await see(palette);
    await see(ctx.page.getByRole('listbox', { name: '候補の一覧' }));
    await input(ctx).press('Escape');
    await expect(palette).toHaveCount(0);
  }),
  presence('P0696', 'chat', async (ctx) => {
    await input(ctx).fill('/model');
    await see(ctx.page.getByRole('listbox', { name: '候補の一覧' }).getByRole('option').filter({ hasText: '/model' }));
    await input(ctx).press('Enter');
    await see(ctx.page.getByRole('listbox', { name: '/model の選択肢' }).getByRole('option').filter({ hasText: /opus|sonnet/i }));
  }),
  presence('P0698', 'm-chat', async (ctx) => {
    await see(ctx.page.getByRole('tablist', { name: '表示モード' }));
    if (ctx.side === 'base') {
      await see(button(ctx, 'トランスクリプトの表示スタイル'));
    } else {
      // Wait for the conversation to be drawn before saying the style control is not there.
      await see(log(ctx).getByText('見本の依頼です'));
      await expect(button(ctx, 'トランスクリプトの表示スタイル')).toHaveCount(0);
      await expect(ctx.page.getByRole('button', { name: /スタイル/ })).toHaveCount(0);
    }
    await see(input(ctx));
  }),
  behavior('P0699', 'chat', async (ctx) => {
    const [chooser] = await Promise.all([ctx.page.waitForEvent('filechooser'), button(ctx, 'ファイルを添付').click()]);
    await chooser.setFiles({ name: 'parity.txt', mimeType: 'text/plain', buffer: Buffer.from('parity') });
    await expect(input(ctx)).toHaveValue(/attachments.*parity\.txt/, { timeout: 10_000 });
  }),
  behavior('P0666', 'chat', async (ctx) => {
    const line = { uuid: 'late', type: 'assistant', timestamp: new Date().toISOString(), message: { role: 'assistant', model: 'claude-parity', content: [{ type: 'text', text: '後から届いた発言' }] } };
    fs.appendFileSync(ctx.seed.chat.filePath, `${JSON.stringify(line)}\n`);
    await expect(log(ctx).getByText('後から届いた発言').first()).toBeVisible({ timeout: 10_000 });
  }),
];
