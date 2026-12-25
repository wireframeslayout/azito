// Opens each screen of one build, runs the checks of the rows seen there and records what is on the screen.
// Run through run.mjs.
import fs from 'node:fs';
import { test, type Browser } from '@playwright/test';
import { Harness } from '../fixtures/harness';
import { seed, type Seed } from './seed';
import { screens } from './screens';
import { taskDetailChecks } from './checks/taskDetail';
import { chatChecks } from './checks/chat';
import { serverChecks } from './checks/server';
import type { Check, Ctx, Screen } from './types';

const ONLY = process.env.PARITY_ONLY ? process.env.PARITY_ONLY.split(',') : undefined;
/** `PARITY_ONLY=P0828,P0829`: just those, while writing checks. */
const CHECKS: Check[] = [...taskDetailChecks, ...chatChecks, ...serverChecks].filter((check) => !ONLY || check.ids.some((id) => ONLY.includes(id)));
const ACTION_TIMEOUT_MS = 6000;

export interface RowResult { level: Check['level']; screen: string; pass: boolean; error?: string }
export interface BuildResult { rows: Record<string, RowResult>; screens: Record<string, string[]> }

async function contextOf(browser: Browser, harness: Harness, screen: Screen) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, hasTouch: screen.viewport === 'mobile', locale: 'ja-JP' });
  context.setDefaultTimeout(ACTION_TIMEOUT_MS);
  await context.addInitScript((token) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
  }, harness.uiToken);
  return context;
}

/** What can be read and operated on the screen, with what changes from run to run taken out. */
function inventory(snapshot: string): string[] {
  const lines = snapshot.split('\n')
    .map((line) => line.trim().replace(/^- /, ''))
    .filter((line) => /^'?(button|menuitem|tab|link|textbox|combobox|checkbox|radio|switch|option|heading|treeitem|meter|term)\b/.test(line))
    // The bottom bar and the active windows say how things are at that moment, not what can be done.
    .filter((line) => !/Hub|稼働検知|アクティブウィンドウ|稼働ステータス|^button "[^"]*· W-\d+"/.test(line))
    .map((line) => line.replace(/\/tmp\/[^\s"]+/g, '/tmp/*').replace(/\b[0-9a-f]{7,}\b/g, '*').replace(/\d+/g, '0').replace(/:$/, ''));
  return [...new Set(lines)].sort();
}

async function onScreen(browser: Browser, harness: Harness, data: Seed, name: string, work: (ctx: Ctx) => Promise<void>): Promise<void> {
  const context = await contextOf(browser, harness, screens[name]!);
  try {
    const ctx: Ctx = { page: await context.newPage(), seed: data, harness };
    await screens[name]!.open(ctx);
    // What is loaded after the screen appears (status, resources, the conversation). A screen that keeps asking is not
    // waited for beyond a few seconds.
    await ctx.page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
    await ctx.page.waitForTimeout(800);
    await work(ctx);
  } finally {
    await context.close();
  }
}

const short = (err: unknown): string => String(err).replace(/\u001b\[[0-9;]*m/g, '').split('\n').filter(Boolean).slice(0, 4).join(' | ').slice(0, 300);

test('one build', async ({ browser }) => {
  const harness = await Harness.start({ repoRoot: process.env.PARITY_ROOT, ownHome: true });
  const result: BuildResult = { rows: {}, screens: {} };
  try {
    const data = await seed(harness);
    for (const name of ONLY && !ONLY.includes('screens') ? [] : Object.keys(screens)) {
      try {
        await onScreen(browser, harness, data, name, async ({ page }) => {
          const snapshot = await page.locator('body').ariaSnapshot();
          result.screens[name] = inventory(snapshot);
          // For writing checks: the whole screen as text and picture.
          if (process.env.PARITY_DUMP) {
            fs.writeFileSync(`${process.env.PARITY_DUMP}/${name}.yml`, snapshot);
            await page.screenshot({ path: `${process.env.PARITY_DUMP}/${name}.png` });
          }
        });
      } catch (err) {
        result.screens[name] = [`(could not be opened: ${short(err)})`];
      }
    }
    for (const check of CHECKS) {
      let outcome: { pass: boolean; error?: string };
      try {
        // A screen of its own for every check: what one opens or changes on the page is not there for the next.
        await onScreen(browser, harness, data, check.screen, async (ctx) => {
          try {
            await check.run(ctx);
          } catch (err) {
            if (process.env.PARITY_DUMP) {
              fs.writeFileSync(`${process.env.PARITY_DUMP}/${check.ids[0]}.yml`, await ctx.page.locator('body').ariaSnapshot());
              await ctx.page.screenshot({ path: `${process.env.PARITY_DUMP}/${check.ids[0]}.png` });
            }
            throw err;
          }
        });
        outcome = { pass: true };
      } catch (err) {
        outcome = { pass: false, error: short(err) };
      }
      for (const id of check.ids) result.rows[id] = { level: check.level, screen: check.screen, ...outcome };
    }
  } finally {
    fs.writeFileSync(process.env.PARITY_RESULT!, JSON.stringify(result, null, 1));
    await harness.stop();
  }
});
