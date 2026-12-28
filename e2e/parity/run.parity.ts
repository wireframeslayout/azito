// Opens each screen of one build, runs the checks of the rows seen there and records what is on the screen.
// Run through run.mjs.
import fs from 'node:fs';
import { expect, test, type Browser } from '@playwright/test';
import { Harness } from '../fixtures/harness';
import { seed, type Seed } from './seed';
import { screens } from './screens';
import { survey } from './survey';
import { intercept, normalize, record, routePattern, type Sent } from './requests';
import { WRITES } from './writes';
import { misaoWrites, startMisaoHub } from './writes/misao';
import { taskDetailChecks } from './checks/taskDetail';
import { chatChecks } from './checks/chat';
import { serverChecks } from './checks/server';
import type { Check, Ctx, Screen, Write } from './types';

const ONLY = process.env.PARITY_ONLY ? process.env.PARITY_ONLY.split(',') : undefined;
/** `PARITY_ONLY=P0828,P0829`: just those, while writing checks. */
const CHECKS: Check[] = [...taskDetailChecks, ...chatChecks, ...serverChecks].filter((check) => !ONLY || check.ids.some((id) => ONLY.includes(id)));
const ACTION_TIMEOUT_MS = 6000;
const SIDE = process.env.PARITY_SIDE === 'base' ? 'base' : 'head';

export interface RowResult { level: Check['level']; screen: string; pass: boolean; error?: string; sent: Sent }
export interface BuildResult {
  rows: Record<string, RowResult>;
  /** Each screen of the survey: what is on it and what it asked for while opening. */
  screens: Record<string, { items: string[]; sent: Sent }>;
  /** By route: whether an operation made the request, and everything that operation sent. */
  writes: Record<string, { pass: boolean; error?: string; sent: Sent }>;
}

async function contextOf(browser: Browser, harness: Harness, screen: Screen) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, hasTouch: screen.viewport === 'mobile', locale: 'ja-JP', serviceWorkers: 'block' });
  context.setDefaultTimeout(ACTION_TIMEOUT_MS);
  await context.addInitScript((token) => {
    sessionStorage.setItem('azito_ui_token', token);
    localStorage.setItem('azito-language', 'ja');
  }, harness.uiToken);
  return context;
}

/** What is written on the screen and can be operated, with what changes from run to run taken out. */
function inventory(snapshot: string): string[] {
  const lines = snapshot.split('\n')
    .map((line) => line.trim().replace(/^- /, ''))
    .filter((line) => line !== '' && !/^(img|status|alert|text):?$/.test(line))
    // The bottom bar and the active windows say how things are at that moment, not what can be done.
    .filter((line) => !/Hub|稼働検知|アクティブウィンドウ|稼働ステータス|· W-\d+|^text: ❯/.test(line))
    .map((line) => normalize(line).replace(/\d+/g, '0').replace(/:$/, ''));
  return [...new Set(lines)].sort();
}

/** After the screen appears, what it loads. A screen that keeps asking is not waited for beyond a few seconds. */
const settle = async (ctx: Ctx): Promise<void> => {
  await ctx.page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
  await ctx.page.waitForTimeout(800);
  // On a loaded machine a screen is still loading when the network goes quiet for a moment.
  await expect(ctx.page.getByText(/読み込み中|読込中/).filter({ visible: true })).toHaveCount(0, { timeout: 30_000 }).catch(() => undefined);
};

async function inContext(browser: Browser, harness: Harness, data: Seed, screen: Screen, work: (ctx: Ctx) => Promise<void>): Promise<void> {
  const context = await contextOf(browser, harness, screen);
  try {
    await work({ page: await context.newPage(), seed: data, harness, side: SIDE });
  } finally {
    await context.close();
  }
}

const short = (err: unknown): string => String(err).replace(/\u001b\[[0-9;]*m/g, '').split('\n').filter(Boolean).slice(0, 4).join(' | ').slice(0, 300);

async function dump(ctx: Ctx, name: string): Promise<void> {
  if (!process.env.PARITY_DUMP) return;
  fs.writeFileSync(`${process.env.PARITY_DUMP}/${name}.yml`, await ctx.page.locator('body').ariaSnapshot());
  await ctx.page.screenshot({ path: `${process.env.PARITY_DUMP}/${name}.png` });
}

async function lookAt(browser: Browser, harness: Harness, data: Seed, name: string): Promise<BuildResult['screens'][string]> {
  const screen = survey[name]!;
  let seen: BuildResult['screens'][string] = { items: [], sent: { writes: [], reads: [] } };
  try {
    await inContext(browser, harness, data, screen, async (ctx) => {
      const recording = record(ctx.page);
      await screen.open(ctx);
      await settle(ctx);
      seen = { items: inventory(await ctx.page.locator('body').ariaSnapshot()), sent: recording.sent };
      recording.stop();
      await dump(ctx, `screen-${name}`);
    });
  } catch (err) {
    seen.items = [`(could not be opened: ${short(err)})`];
  }
  return seen;
}

/** The check of one row, on a screen of its own: what one opens or changes on the page is not there for the next. */
async function runCheck(browser: Browser, harness: Harness, data: Seed, check: Check): Promise<RowResult> {
  const result: RowResult = { level: check.level, screen: check.screen, pass: false, sent: { writes: [], reads: [] } };
  try {
    await inContext(browser, harness, data, screens[check.screen]!, async (ctx) => {
      await screens[check.screen]!.open(ctx);
      await settle(ctx);
      // From here on, what the operation itself sends.
      const recording = record(ctx.page);
      try {
        await check.run(ctx);
        await ctx.page.waitForTimeout(500);
        result.pass = true;
      } catch (err) {
        await dump(ctx, check.ids[0]!);
        throw err;
      } finally {
        recording.stop();
        result.sent = recording.sent;
      }
    });
  } catch (err) {
    result.error = short(err);
  }
  return result;
}

async function runWrite(browser: Browser, harness: Harness, data: Seed, item: Write): Promise<BuildResult['writes'][string]> {
  const result: BuildResult['writes'][string] = { pass: false, sent: { writes: [], reads: [] } };
  const screen = screens[item.screen] ?? survey[item.screen];
  try {
    if (!screen) throw new Error(`no screen ${item.screen}`);
    await inContext(browser, harness, data, screen, async (ctx) => {
      await intercept(ctx.page, item.stubs ?? {});
      await screen.open(ctx);
      await settle(ctx);
      const recording = record(ctx.page);
      try {
        await item.run(ctx);
        const pattern = routePattern(item.route);
        await expect.poll(() => recording.sent.writes.some((line) => pattern.test(line)), { message: `${item.route} was not sent` }).toBe(true);
        await ctx.page.waitForTimeout(500);
        result.pass = true;
      } catch (err) {
        await dump(ctx, `write-${item.route.replace(/\W+/g, '-')}`);
        throw err;
      } finally {
        recording.stop();
        result.sent = recording.sent;
      }
    });
  } catch (err) {
    result.error = short(err);
  }
  return result;
}

/** `PARITY_ONLY` with `writes` runs them all; with a part of a route, the ones that have it. */
const selected = (writes: Write[]): Write[] => writes.filter((w) => !ONLY || ONLY.includes('writes') || ONLY.some((o) => w.route.includes(o)));

test('one build', async ({ browser }) => {
  const harness = await Harness.start({ repoRoot: process.env.PARITY_ROOT, ownHome: true });
  const result: BuildResult = { rows: {}, screens: {}, writes: {} };
  try {
    const data = await seed(harness);
    // `PARITY_ONLY` with `screens` (or a screen's name) surveys too.
    for (const name of Object.keys(survey).filter((n) => !ONLY || ONLY.includes('screens') || ONLY.includes(n))) {
      result.screens[name] = await lookAt(browser, harness, data, name);
    }
    for (const check of CHECKS) {
      const outcome = await runCheck(browser, harness, data, check);
      for (const id of check.ids) result.rows[id] = outcome;
    }
    // `PARITY_ONLY` with `writes` runs them all; with a part of a route, the ones that have it.
    for (const item of selected(WRITES)) result.writes[item.route] = await runWrite(browser, harness, data, item);
    await harness.stop();
    // What only misao offers is operated on a hub of its own, after the other one is gone.
    const onMisao = selected(misaoWrites);
    if (onMisao.length > 0) {
      const misao = await startMisaoHub(process.env.PARITY_ROOT);
      try {
        for (const item of onMisao) result.writes[item.route] = await runWrite(browser, misao.harness, { ...data, projectId: misao.projectId }, item);
      } finally {
        await misao.stop();
      }
    }
  } finally {
    fs.writeFileSync(process.env.PARITY_RESULT!, JSON.stringify(result, null, 1));
    await harness.stop();
  }
});
