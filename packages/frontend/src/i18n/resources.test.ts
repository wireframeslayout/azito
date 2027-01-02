import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

const LOCALES_DIR = join(__dirname, 'locales');

function collectKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      keys.push(...collectKeys(v as Record<string, unknown>, full));
    } else {
      keys.push(full);
    }
  }
  return keys.sort();
}

function extractInterpolationVars(value: string): string[] {
  const matches = value.match(/\{\{(\w+)\}\}/g) ?? [];
  return matches.map((m) => m.slice(2, -2)).sort();
}

function loadNamespace(lang: string, ns: string): Record<string, unknown> {
  const filePath = join(LOCALES_DIR, lang, `${ns}.json`);
  return JSON.parse(readFileSync(filePath, 'utf-8'));
}

function getNamespaces(): string[] {
  const enFiles = readdirSync(join(LOCALES_DIR, 'en'));
  return enFiles.filter((f) => f.endsWith('.json')).map((f) => f.replace('.json', ''));
}

function getLeafValues(obj: Record<string, unknown>, prefix = ''): Array<{ key: string; value: string }> {
  const entries: Array<{ key: string; value: string }> = [];
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      entries.push(...getLeafValues(v as Record<string, unknown>, full));
    } else if (typeof v === 'string') {
      entries.push({ key: full, value: v });
    }
  }
  return entries;
}

describe('i18n resources', () => {
  const namespaces = getNamespaces();

  it('en and ja have the same set of namespace files', () => {
    const enNs = readdirSync(join(LOCALES_DIR, 'en')).filter((f) => f.endsWith('.json')).sort();
    const jaNs = readdirSync(join(LOCALES_DIR, 'ja')).filter((f) => f.endsWith('.json')).sort();
    expect(enNs).toEqual(jaNs);
  });

  for (const ns of namespaces) {
    describe(`namespace: ${ns}`, () => {
      it('en and ja have the same key structure', () => {
        const enData = loadNamespace('en', ns);
        const jaData = loadNamespace('ja', ns);
        const enKeys = collectKeys(enData);
        const jaKeys = collectKeys(jaData);
        expect(enKeys).toEqual(jaKeys);
      });

      it('no empty string values in en', () => {
        const enData = loadNamespace('en', ns);
        const leaves = getLeafValues(enData);
        for (const { key, value } of leaves) {
          expect(value, `en/${ns}.json key "${key}" is empty`).not.toBe('');
        }
      });

      it('no empty string values in ja', () => {
        const jaData = loadNamespace('ja', ns);
        const leaves = getLeafValues(jaData);
        for (const { key, value } of leaves) {
          expect(value, `ja/${ns}.json key "${key}" is empty`).not.toBe('');
        }
      });

      it('interpolation variables match between en and ja', () => {
        const enData = loadNamespace('en', ns);
        const jaData = loadNamespace('ja', ns);
        const enLeaves = getLeafValues(enData);
        const jaLeaves = getLeafValues(jaData);

        const jaMap = new Map(jaLeaves.map((l) => [l.key, l.value]));
        for (const { key, value } of enLeaves) {
          const jaValue = jaMap.get(key);
          if (!jaValue) continue;
          const enVars = extractInterpolationVars(value);
          const jaVars = extractInterpolationVars(jaValue);
          expect(enVars, `interpolation mismatch in ${ns}.${key}`).toEqual(jaVars);
        }
      });
    });
  }
});

describe("the new screen's words (next.json)", () => {
  for (const lang of ['en', 'ja']) {
    const overlay = getLeafValues(loadNamespace(lang, 'next'));

    it(`${lang}: lays words only over keys that exist, with the same interpolation`, () => {
      for (const { key, value } of overlay) {
        const [ns, ...path] = key.split('.');
        const base = new Map(getLeafValues(loadNamespace(lang, ns)).map((leaf) => [leaf.key, leaf.value]));
        const under = base.get(path.join('.'));
        expect(under, `${lang}/next.json key "${key}" has nothing under it`).toBeDefined();
        expect(extractInterpolationVars(value), `interpolation mismatch in ${lang} ${key}`).toEqual(extractInterpolationVars(under!));
      }
    });
  }
});

// A message that tells the person to press something has to name it as the button does. Every name in quotes in these
// messages is looked up among the buttons' own words, as the new screen has them (base with next.json over it).
describe('the button names that messages quote', () => {
  const MESSAGES = [
    'workspace:workflow.batch.next.', 'workspace:workflow.problem.', 'workspace:workflow.reason.', 'workspace:workflow.batchStart.',
    'workspace:workflow.files.', 'workspace:workflow.start.', 'chat:errors.', 'settings:system.workflowWaits.', 'settings:system.runningTasks',
  ];
  // The keys of what a quoted name points at: a button, or a place, a field or a state the screen shows by that name.
  const BUTTONS = [
    'workspace:actions.choice.', 'workspace:actions.detail.step.recheck', 'workspace:actions.detail.step.stop',
    'workspace:workflow.batch.resume', 'workspace:workflow.batchStart.choice.', 'workspace:workflow.start.submit',
    'workspace:workflow.start.continue', 'workspace:workflow.start.new', 'workspace:workflow.run.stop', 'chat:cli.back',
    'chat:cli.keepChat', 'chat:cli.inUse', 'servers:overview.maxChatsLabel', 'workspace:frame.next.nav.environments',
    'workspace:frame.next.nav.actions', 'workspace:workflow.run.tab',
  ];
  // Names of Windows' own screens.
  const NOT_OURS = new Set(['Windows セキュリティ', 'アプリとブラウザー コントロール', 'Windows Security', 'App & browser control']);

  const effective = (lang: string) => {
    const words = new Map<string, string>();
    const overlay = new Map(getLeafValues(loadNamespace(lang, 'next')).map((leaf) => [leaf.key.replace('.', ':'), leaf.value]));
    for (const ns of getNamespaces().filter((name) => name !== 'next')) {
      for (const { key, value } of getLeafValues(loadNamespace(lang, ns))) words.set(`${ns}:${key}`, overlay.get(`${ns}:${key}`) ?? value);
    }
    return words;
  };
  const starts = (key: string, prefixes: string[]) => prefixes.some((prefix) => key.startsWith(prefix));

  for (const [lang, quoted] of [['ja', /「([^「」{}]+)」/g], ['en', /“([^“”{}]+)”/g]] as const) {
    it(`${lang}: are the words of a button`, () => {
      const words = effective(lang);
      const buttons = new Set([...words].filter(([key]) => starts(key, BUTTONS)).map(([, value]) => value));
      const wrong: string[] = [];
      let found = 0;
      for (const [key, value] of words) {
        if (!starts(key, MESSAGES)) continue;
        for (const [, name] of value.matchAll(quoted)) {
          found += 1;
          if (!buttons.has(name) && !NOT_OURS.has(name)) wrong.push(`${key}: ${name}`);
        }
      }
      expect(found).toBeGreaterThan(20);
      expect(wrong).toEqual([]);
    });
  }
});
