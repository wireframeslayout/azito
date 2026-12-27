// A check ties one row of the ledger (ledger.jsonl) to what shows that the operation is still there.
import { expect, type Locator, type Page } from '@playwright/test';
import type { Harness } from '../fixtures/harness';
import type { Seed } from './seed';

export interface Ctx {
  page: Page;
  seed: Seed;
  harness: Harness;
  /** Which checkout is being run: the earlier version or the current one. */
  side: 'base' | 'head';
}

export type Viewport = 'pc' | 'mobile';

export interface Screen {
  viewport: Viewport;
  /** From a new browser context (nothing remembered) to the state the checks look at. */
  open(ctx: Ctx): Promise<void>;
}

/**
 * `presence`: the way in (a button, a menu item, a text) is there. It does not count as passing the row.
 * `behavior`: it was operated, and what the row says happened.
 */
export type Level = 'presence' | 'behavior';

export interface Check {
  /** `P0835`, or several rows one look answers. */
  ids: string[];
  screen: string;
  level: Level;
  run(ctx: Ctx): Promise<void>;
}

export const presence = (ids: string | string[], screen: string, run: Check['run']): Check => ({ ids: [ids].flat(), screen, level: 'presence', run });
export const behavior = (ids: string | string[], screen: string, run: Check['run']): Check => ({ ids: [ids].flat(), screen, level: 'behavior', run });

/** Why a row has no check. */
export const REASONS = {
  agent_run: 'needs a real run of an agent (phases, prompts, completion)',
  remote_server: 'needs a real SSH or agent server',
  environment: 'needs another environment (no misao or tmux there, an old version, a failure to provoke)',
  terminal_browser: 'needs a live terminal or the shared browser behaving as in real use',
  device: 'needs a real device (IME, touch gestures)',
  timing: 'happens by itself over time (polling, automatic refresh)',
  data: 'needs sample data the seed does not make yet',
  not_written: 'can be checked with the current seed; the check is not written yet',
  removed: 'the operation was taken out on purpose (#881)',
} as const;

export type Reason = keyof typeof REASONS;

export const see = async (locator: Locator): Promise<void> => {
  await expect(locator.filter({ visible: true }).first()).toBeVisible();
};
export const gone = async (locator: Locator): Promise<void> => {
  await expect(locator).toHaveCount(0);
};

/**
 * One changing request of the screen (a route of the contract): an operation that makes it. Every such request is answered
 * here and never reaches the hub, so nothing changes between checks and nothing goes outside (GitHub, a push service, a
 * remote machine). What is compared between the builds is what was sent.
 */
export interface Write {
  /** As the contract names it: `POST /api/units/:id/execute`. */
  route: string;
  screen: string;
  run(ctx: Ctx): Promise<void>;
  /** Answers by `METHOD /path-pattern`, for what the screen has to read to get there, or for a reply the operation needs. */
  stubs?: Record<string, unknown>;
}

export const write = (route: string, screen: string, run: Write['run'], stubs?: Write['stubs']): Write => ({ route, screen, run, ...(stubs && { stubs }) });
