// What a phone shows while its keyboard is open. The browser of the tests has no such keyboard: what one does to the page
// (only the visual viewport gets smaller; the numbers are those of Safari on an iPhone 17) is played to it.
import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures/test';

const PAGE = 714;
const ABOVE_KEYBOARD = 376;
test.use({ viewport: { width: 402, height: PAGE }, hasTouch: true, isMobile: true, serviceWorkers: 'block', actionTimeout: 15_000 });

const keyboard = (page: Page, open: boolean) => page.evaluate((height) => {
  Object.defineProperty(window.visualViewport!, 'height', { configurable: true, get: () => height });
  window.visualViewport!.dispatchEvent(new Event('resize'));
}, open ? ABOVE_KEYBOARD : PAGE);

const edges = async (page: Page, selector: string) => {
  const box = (await page.locator(selector).first().boundingBox())!;
  return { top: box.y, bottom: box.y + box.height };
};

test('the last row of a terminal stays above the keys, and the keys above the keyboard', async ({ app, harness }) => {
  const label = 'e2e-mobile-keyboard';
  const projectId = await harness.createProject(label);
  const agent = await harness.startFakeAgent(label, 'keys', { supervised: false });
  const { id } = await harness.api<{ id: number }>(`/projects/${projectId}/windows`, {
    method: 'POST', body: JSON.stringify({ server_name: 'local', tmux_target: agent.target, label, window_type: 'terminal' }),
  });
  await app.goto(`${harness.baseUrl}/workspace/${projectId}?windowId=${id}&server=local`);
  await expect(app.locator('.xterm-screen')).toBeVisible();
  const keys = '[role="toolbar"]:has(button:text-is("Esc"))';

  /** No row is hidden, and there is no room for two more. */
  const fits = async (bottom: number) => expect(async () => {
    const screen = await edges(app, '.xterm-screen');
    const bar = await edges(app, keys);
    expect(bar.bottom).toBeLessThanOrEqual(bottom);
    expect(screen.bottom).toBeLessThanOrEqual(bar.top);
    expect(bar.top - screen.bottom).toBeLessThan(30);
    expect(screen.top).toBeGreaterThanOrEqual((await edges(app, ".xterm")).top);
  }).toPass({ timeout: 10_000 });

  await fits(PAGE);
  const closed = await edges(app, '.xterm-screen');
  await keyboard(app, true);
  await fits(ABOVE_KEYBOARD);
  expect((await edges(app, keys)).bottom).toBe(ABOVE_KEYBOARD);
  await keyboard(app, false);
  await fits(PAGE);
  expect(await edges(app, '.xterm-screen')).toEqual(closed);

  // The pad of more keys: beside the rows, not over them, until it is dragged somewhere.
  const pad = '[role="dialog"][aria-label="キーボードコントロール"]';
  await app.getByRole('button', { name: 'キーボード操作パッドを表示' }).click();
  for (const open of [false, true]) {
    await keyboard(app, open);
    await expect(async () => {
      const box = await edges(app, pad);
      expect((await edges(app, '.xterm-screen')).bottom).toBeLessThanOrEqual(box.top);
      expect(box.bottom).toBeLessThanOrEqual((await edges(app, keys)).top);
    }).toPass({ timeout: 10_000 });
  }
  await keyboard(app, false);
  const grip = (await app.getByRole('separator', { name: 'ドラッグして移動' }).boundingBox())!;
  await app.mouse.move(grip.x + 5, grip.y + 5);
  await app.mouse.down();
  await app.mouse.move(grip.x + 5, grip.y - 200, { steps: 4 });
  await app.mouse.up();
  await fits(PAGE);
  expect((await edges(app, pad)).bottom).toBeLessThan((await edges(app, keys)).top - 100);
  await harness.deleteWindow(id);
});

test('a field in the lower half of a long form is still seen with the keyboard open', async ({ app, harness }) => {
  await app.goto(`${harness.baseUrl}/settings/storage`);
  const field = app.getByRole('textbox').last().or(app.getByRole('spinbutton').last()).last();
  await field.focus();
  expect((await field.boundingBox())!.y).toBeGreaterThan(ABOVE_KEYBOARD);
  await keyboard(app, true);
  await expect(async () => {
    const box = (await field.boundingBox())!;
    expect(box.y).toBeGreaterThan(0);
    expect(box.y + box.height).toBeLessThanOrEqual(ABOVE_KEYBOARD);
  }).toPass({ timeout: 5_000 });
});
