// A project's theme on the new screen is inside its terminals only: the screen keeps the theme the person chose.
// Real hub, real tmux of its own.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { Harness } from '../fixtures/harness';

test.use({ serviceWorkers: 'block', actionTimeout: 15_000 });

const NORD = { background: 'rgb(46, 52, 64)', foreground: 'rgb(216, 222, 233)' };
const DRACULA = { background: 'rgb(40, 42, 54)', foreground: 'rgb(248, 248, 242)' };
const PAPER = { background: 'rgb(250, 246, 232)', foreground: 'rgb(60, 50, 30)' };

const LIGHT_PALETTE = {
  background: '#f6f8fa', foreground: '#1f2328', cursor: '#0969da', selectionBackground: 'rgba(9,105,218,0.25)',
  black: '#24292f', red: '#cf222e', green: '#116329', yellow: '#4d2d00', blue: '#0969da', magenta: '#8250df', cyan: '#1b7c83', white: '#6e7781',
  brightBlack: '#57606a', brightRed: '#a40e26', brightGreen: '#1a7f37', brightYellow: '#633c01', brightBlue: '#218bff', brightMagenta: '#a475f9', brightCyan: '#3192aa', brightWhite: '#8c959f',
};
const NO_BACKGROUND = { scope: 'terminal', mode: 'none', imageOpacity: 0.3, overlay: { kind: 'none', intensity: 0.5 } };
const paper = { name: 'Paper', palette: { ...LIGHT_PALETTE, background: '#faf6e8', foreground: '#3c321e' }, background: NO_BACKGROUND };
const light = { presetId: 'custom', name: 'Light', palette: LIGHT_PALETTE, background: { ...NO_BACKGROUND, scope: 'app' } };

/** The values of the root that the theme writes: the colors of the whole screen. */
const screenColors = (page: Page) => page.evaluate(() => {
  const style = getComputedStyle(document.documentElement);
  return ['--surface-base', '--surface-fg', '--surface-accent', '--text', '--text-dim', '--md-link'].map((name) => style.getPropertyValue(name).trim()).join(' | ');
});

const terminals = (page: Page) => page.locator('.xterm').filter({ visible: true });

/** What the terminals on screen are drawn with, from left to right. */
async function drawn(page: Page) {
  return page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.xterm')]
    .filter((xterm) => xterm.offsetParent !== null)
    .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
    .map((xterm) => {
      let node: HTMLElement | null = xterm;
      while (node && !node.querySelector(':scope > [data-terminal-backdrop]')) node = node.parentElement;
      const layer = node?.querySelector<HTMLElement>(':scope > [data-terminal-backdrop] > div');
      return {
        background: layer ? getComputedStyle(layer).backgroundColor : null,
        foreground: getComputedStyle(xterm.querySelector('.xterm-rows')!).color,
      };
    }));
}

interface Terminal { projectId: number; windowId: number; name: string }

async function terminal(harness: Harness, name: string): Promise<Terminal> {
  const projectId = await harness.createProject(name);
  const dir = path.join(harness.rootDir, name);
  fs.mkdirSync(dir);
  await harness.api(`/projects/${projectId}/servers/local`, { method: 'PUT', body: JSON.stringify({ working_directory: dir }) });
  await harness.tmux(['new-session', '-d', '-s', `t-${name}`, '-n', 'sh', '-x', '200', '-y', '50', '-c', dir, '/bin/sh']);
  const { id } = await harness.api<{ id: number }>(`/projects/${projectId}/windows`, {
    method: 'POST',
    body: JSON.stringify({ server_name: 'local', tmux_target: `t-${name}:sh`, label: name, window_type: 'terminal' }),
  });
  // A plain, a reversed and a linked line, to be read against the project's colors.
  await harness.tmux(['send-keys', '-t', `t-${name}:sh`, `clear; PS1='$ '; echo ${name}; printf '\\033[7m reversed \\033[0m \\033[34mblue\\033[0m\\n'; echo https://example.com/docs`, 'Enter']);
  return { projectId, windowId: id, name };
}

/** The choice of frame and themes of this browser, put there once: what the page itself changes stays. */
async function seed(page: Page, harness: Harness, frame: 'current' | 'next', store: object) {
  await page.addInitScript(([token, choice, themes]) => {
    sessionStorage.setItem('azito_ui_token', token);
    if (localStorage.getItem('azito-language')) return;
    localStorage.setItem('azito-language', 'ja');
    localStorage.setItem('azito.workspaceFrame', choice);
    localStorage.setItem('azito-terminal-theme', themes);
  }, [harness.uiToken, frame, JSON.stringify(store)]);
}

const open = (page: Page, harness: Harness, t: Terminal) => page.goto(`${harness.baseUrl}/workspace/${t.projectId}?server=local&windowId=${t.windowId}`);
const shot = async (page: Page, name: string) => {
  // Taken once no terminal is still under its "connecting" cover.
  await expect(page.locator('.terminal-loading-overlay')).toHaveCount(0);
  if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
};

async function setUp() {
  const harness = await Harness.start({ ownHome: true, env: { SHELL: '/bin/sh', LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' } });
  const nord = await terminal(harness, 'nord-shop');
  const dracula = await terminal(harness, 'dracula-api');
  const plain = await terminal(harness, 'plain-site');
  const store = (themes: [string, string], global?: object) => ({
    version: 1, ...(global ? { global } : {}), customThemes: { 'user-paper': paper },
    projectOverrides: { [nord.projectId]: themes[0], [dracula.projectId]: themes[1] },
  });
  return { harness, nord, dracula, plain, store };
}

/** Two terminals of two projects side by side, as tabs of the screen. */
async function sideBySide(page: Page, harness: Harness, left: Terminal, right: Terminal) {
  await open(page, harness, left);
  await expect(terminals(page)).toHaveCount(1);
  await open(page, harness, right);
  await page.getByRole('tab', { name: new RegExp(left.name) }).click();
  await expect(terminals(page).getByText(left.name).first()).toBeVisible();
  await page.getByRole('tab', { name: new RegExp(right.name) }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '右に分割' }).click();
  await expect(terminals(page)).toHaveCount(2);
}

test('new screen: each terminal wears its project, and the screen does not', async ({ browser }) => {
  test.setTimeout(240_000);
  const { harness, nord, dracula, plain, store } = await setUp();
  try {
    for (const [label, global] of [['dark', undefined], ['light', light]] as const) {
      const themes: [string, string] = label === 'dark' ? ['nord', 'dracula'] : ['user-paper', 'dracula'];
      const first = label === 'dark' ? NORD : PAPER;
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
      const page = await context.newPage();
      await seed(page, harness, 'next', store(themes, global));
      await page.goto(`${harness.baseUrl}/settings/appearance`);
      await expect(page.getByText('そのプロジェクトの端末の中だけに適用')).toBeVisible();
      const chosen = await screenColors(page);

      await open(page, harness, nord);
      await expect.poll(() => drawn(page)).toEqual([first]);
      expect(await screenColors(page)).toBe(chosen);
      // Reversed text is the project's background, and the selection is the project's.
      await expect.poll(() => page.locator('.xterm-rows .xterm-fg-257').first().evaluate((el) => getComputedStyle(el).color)).toBe(first.background);
      await terminals(page).getByText('nord-shop').first().dblclick();
      await expect(page.locator('.xterm-selection div').first()).toBeVisible();
      await shot(page, `real-${label}-one-1440`);

      await open(page, harness, plain);
      await expect(terminals(page)).toHaveCount(1);
      const [own] = await drawn(page);
      expect([NORD.foreground, PAPER.foreground, DRACULA.foreground]).not.toContain(own.foreground);
      expect(await screenColors(page)).toBe(chosen);

      await page.getByRole('button', { name: 'plain-site を閉じる' }).click();
      await sideBySide(page, harness, nord, dracula);
      await expect.poll(() => drawn(page)).toEqual([first, DRACULA]);
      expect(await screenColors(page)).toBe(chosen);
      await shot(page, `real-${label}-two-1440`);

      // The project's tab, a thread's page and a global page: the same colors.
      for (const url of [`/projects/${dracula.projectId}`, `/workspace/${nord.projectId}`, '/servers', '/settings/appearance']) {
        await page.goto(`${harness.baseUrl}${url}`);
        await page.waitForTimeout(500);
        expect(await screenColors(page), url).toBe(chosen);
      }

      // The page of a server: a terminal there wears the project of the window chosen.
      await page.goto(`${harness.baseUrl}/servers/local/windows`);
      for (const [t, colors] of [[nord, first], [dracula, DRACULA]] as const) {
        // The choice of a window is the one button in the bar over the terminal.
        await page.locator('div[style*="padding: 8px 14px"] > button').click();
        await page.getByRole('button', { name: new RegExp(`· W-${t.windowId} `) }).click();
        await expect.poll(() => drawn(page)).toEqual([colors]);
        expect(await screenColors(page)).toBe(chosen);
      }

      if (label === 'dark') {
        // The project's theme is changed with its terminal open: only the terminal follows.
        await page.goto(`${harness.baseUrl}/settings/appearance`);
        await page.getByRole('combobox', { name: 'nord-shop theme' }).selectOption('dracula');
        expect(await screenColors(page)).toBe(chosen);
        await open(page, harness, nord);
        await expect.poll(async () => (await drawn(page))[0]).toEqual(DRACULA);

        // To the current screen (its own rule: the project over the screen), back, and read again.
        await page.goto(`${harness.baseUrl}/settings/appearance`);
        // Named: with none saved the current screen takes the first of the list, which may be the one with no theme.
        await page.evaluate((id) => localStorage.setItem('workspace-active-project', String(id)), dracula.projectId);
        await page.getByRole('radio', { name: 'いまの画面' }).or(page.getByRole('button', { name: 'いまの画面', exact: true })).click();
        await expect.poll(() => screenColors(page)).not.toBe(chosen);
        await page.getByRole('radio', { name: '新しい画面（作成中）' }).or(page.getByRole('button', { name: '新しい画面（作成中）' })).click();
        await expect.poll(() => screenColors(page)).toBe(chosen);
        await page.reload();
        await expect(page.getByText('そのプロジェクトの端末の中だけに適用')).toBeVisible();
        expect(await screenColors(page)).toBe(chosen);
      }
      await context.close();

      const phone = await browser.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' });
      const small = await phone.newPage();
      await seed(small, harness, 'next', store(themes, global));
      await small.goto(`${harness.baseUrl}/settings/appearance`);
      await expect(small.getByText('そのプロジェクトの端末の中だけに適用')).toBeVisible();
      const smallChosen = await screenColors(small);
      for (const [t, colors, file] of [[nord, first, 'one'], [dracula, DRACULA, 'two']] as const) {
        await open(small, harness, t);
        await expect.poll(() => drawn(small)).toEqual([colors]);
        expect(await screenColors(small)).toBe(smallChosen);
        await shot(small, `real-${label}-${file}-390`);
      }
      await phone.close();
    }
  } finally {
    await harness.stop();
  }
});

test('current screen: switching projects never passes through the chosen colors', async ({ browser }) => {
  test.setTimeout(120_000);
  const { harness, nord, dracula, store } = await setUp();
  try {
    for (const scope of ['terminal', 'app'] as const) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
      const page = await context.newPage();
      await seed(page, harness, 'current', store(['nord', 'dracula'], { background: { ...NO_BACKGROUND, scope } }));
      await page.goto(`${harness.baseUrl}/workspace/${nord.projectId}`);
      const read = () => screenColors(page);
      await expect.poll(read).toContain(scope === 'app' ? '#2e3440' : '#81a1c1');
      // Every value the root has from here on, at each change of its attributes and at each frame drawn.
      await page.evaluate(() => {
        const seen: string[] = [];
        const record = () => {
          const style = getComputedStyle(document.documentElement);
          const value = ['--surface-base', '--surface-accent'].map((name) => style.getPropertyValue(name).trim()).join(' ');
          if (seen.at(-1) !== value) seen.push(value);
        };
        new MutationObserver(record).observe(document.documentElement, { attributes: true });
        const frame = () => { record(); requestAnimationFrame(frame); };
        frame();
        Object.assign(window, { seenColors: seen });
      });
      const go = async (projectId: number) => {
        await page.evaluate((url) => {
          history.pushState({ usr: null, key: String(Math.random()), idx: history.state.idx + 1 }, '', url);
          dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
        }, `/workspace/${projectId}`);
        await page.waitForTimeout(700);
      };
      await go(dracula.projectId);
      await go(nord.projectId);
      await go(dracula.projectId);
      const seen = await page.evaluate(() => (window as unknown as { seenColors: string[] }).seenColors);
      console.log(`current screen, scope ${scope}:`, JSON.stringify(seen));
      expect(seen).toHaveLength(4);
      expect(seen[0]).toBe(seen[2]);
      expect(seen[1]).toBe(seen[3]);
      expect(seen[0]).not.toBe(seen[1]);
      await context.close();
    }
  } finally {
    await harness.stop();
  }
});
