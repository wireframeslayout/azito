// What the search promises (#788, #789), in one place. The two checks that need data or time of their own are asked for
// by name: AZITO_WIKI_BENCH=1 (1,000 pages of 100,000 characters) and AZITO_WIKI_TRIAL=<folder of the knowledge trial>
// with AZITO_WIKI_LABELS=<json: question id -> page ids that hold the answer>.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { createSecretFileGuard } from '../../shared/os/secretFileGuard';
import { serializePage } from './pageFormat';
import { piecesOf, rankPartial } from './partialSearch';
import { SqliteWikiIndexRepository } from './SqliteWikiIndexRepository';
import { createFixture, OPERATOR, PROJECTS, type WikiFixture } from './testing/wikiFixture';
import { projectFolder } from './wikiScope';

const page = (title: string, body: string) => ({ title, kind: 'fact' as const, source: 's', reviewedOn: null, locked: false, autoUpdated: false, body });

let fx: WikiFixture;
let db: SqliteDatabase;
let index: SqliteWikiIndexRepository;
beforeEach(() => {
  fx = createFixture();
  db = openDatabase(join(fx.dir, 'data.db'), { secretFileGuard: createSecretFileGuard(process.platform, process.env) });
  index = new SqliteWikiIndexRepository(db);
});
afterEach(async () => {
  db.close();
  await fx.dispose();
});

const add = (folder: string, pages: Array<[string, string, string]>): void => {
  db.transaction(() => pages.forEach(([id, title, body]) => index.upsert(folder, id, page(title, body))))();
};
/** As the service does: the exact matches, else the partial ones. */
function search(folders: string[], query: string): string[] {
  const exact = index.search(folders, query.split(/[\s。、]+/).filter(Boolean));
  if (exact.length > 0) return exact.map((p) => p.pageId);
  const pieces = piecesOf(query);
  return rankPartial(index.candidates(folders, pieces), pieces).map((r) => r.page.page.pageId);
}

const SENTENCE = 'デプロイについて教えてください';
const FILLER = 'ほかの話題についての長い説明が続きます。\n';

describe('which pages are kept for ranking', () => {
  it('takes a short page about the thing over thirty long ones that mention it once', () => {
    add('a', Array.from({ length: 70 }, (_, i): [string, string, string] => [`long-${i}`, '資料', `${FILLER.repeat(200)}デプロイもある\n`]));
    add('a', [['howto', '資料', 'デプロイの手順\n']]);
    expect(search(['a'], SENTENCE)[0]).toBe('howto');
  });

  it('counts how often a page says it, among pages of one length', () => {
    add('a', Array.from({ length: 70 }, (_, i): [string, string, string] => [`once-${i}`, '資料', `デプロイもある\n${'いろいろ\n'.repeat(20)}`]));
    add('a', [['often', '資料', 'デプロイ デプロイ デプロイ デプロイ デプロイ\n'.repeat(12)]]);
    expect(search(['a'], SENTENCE)[0]).toBe('often');
  });

  it('finds what stands far down a long page', () => {
    add('a', [['long', '資料', `${FILLER.repeat(2000)}本番へのデプロイは担当者が実行する\n`]]);
    expect(search(['a'], '本番にデプロイするときは誰が実行すればよいですか')).toEqual(['long']);
  });
});

it('shows the matching line also where normalizing changes the length', () => {
  add('a', [['wide', '資料', `${'㍿'.repeat(4000)}\nデプロイ手順\n`], ['one-line', '資料', `${'㍿'.repeat(4000)}デプロイ手順\n`]]);
  for (const hit of index.search(['a'], ['デプロイ'])) expect(index.snippet(hit.rowid, ['デプロイ'])).toContain('デプロイ');
});

describe('a hundred thousand pages of another project', () => {
  const mine: Array<[string, string, string]> = [
    ['deploy', '手順', '本番へのデプロイは担当者が権限を確認する\n'],
    ['other', '言葉', '返答は日本語にする\n'],
  ];
  const queries = [SENTENCE, '権限について教えてください', '権限', 'デプロイ', '存在しない言葉の話をしてください'];
  /** The fastest of several runs: what the work takes, not what the machine was doing. */
  const fastest = (): number => Math.min(...Array.from({ length: 7 }, () => {
    const from = process.hrtime.bigint();
    queries.forEach((q) => search(['mine'], q));
    return Number(process.hrtime.bigint() - from) / 1e6;
  }));

  it('change neither what is found nor how long it takes', () => {
    add('mine', mine);
    const results = queries.map((q) => search(['mine'], q));
    const alone = fastest();
    add('theirs', Array.from({ length: 100_000 }, (_, i): [string, string, string] => [`p-${i}`, `デプロイ ${i}`, '権限について教えてください。デプロイの手順\n']));
    expect(queries.map((q) => search(['mine'], q))).toEqual(results);
    // Without the range on their own rows this is tens of times slower; the margin is for a busy machine.
    expect(fastest()).toBeLessThan(alone * 3 + 30);
  }, 600_000);
});

describe.runIf(process.env.AZITO_WIKI_BENCH === '1')('1,000 pages of 100,000 characters', () => {
  it('answers a sentence in about 0.1 s', () => {
    let seed = 7;
    const rand = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    const letters = '復帰公開権限本番環境手順実行担当設定接続端末窓更新版配布検証記録通知承認';
    const words = Array.from({ length: 4000 }, () => Array.from({ length: 2 + rand(3) }, () => letters[rand(letters.length)]).join(''));
    const body = (): string => {
      let text = '';
      while (text.length < 100_000) text += `${words[rand(4000)]}${'のをがにはでと'[rand(7)]}${rand(12) === 0 ? '。\n' : ''}`;
      return text;
    };
    add('a', Array.from({ length: 1000 }, (_, i): [string, string, string] => [`p-${i}`, words[rand(4000)], body()]));
    const times = Array.from({ length: 6 }, () => {
      const query = `${words[rand(4000)]}の${words[rand(4000)]}を${words[rand(4000)]}するときに本番環境で何を確認すればよいですか`;
      const from = process.hrtime.bigint();
      search(['a'], query);
      return Math.round(Number(process.hrtime.bigint() - from) / 1e6);
    });
    console.log(`partial search over 1,000 pages: ${times.join(', ')} ms`);
    expect(Math.max(...times)).toBeLessThan(250);
  }, 900_000);
});

describe.runIf(process.env.AZITO_WIKI_TRIAL !== undefined)('the questions of the knowledge trial', () => {
  it('have the page with the answer in the first five', async () => {
    const trial = process.env.AZITO_WIKI_TRIAL!;
    const labels = JSON.parse(readFileSync(process.env.AZITO_WIKI_LABELS!, 'utf-8')) as Record<string, string[]>;
    const questions = JSON.parse(readFileSync(join(trial, 'eval', 'questions.json'), 'utf-8')) as Array<{ id: string; q: string }>;
    const folder = join(fx.root, projectFolder(PROJECTS[0]));
    mkdirSync(folder, { recursive: true });
    for (const dir of readdirSync(join(trial, 'wiki', 'pages'))) {
      for (const name of readdirSync(join(trial, 'wiki', 'pages', dir))) {
        const text = readFileSync(join(trial, 'wiki', 'pages', dir, name), 'utf-8');
        const title = /^title: (.*)$/m.exec(text)![1].replace(/["\p{Cc}]/gu, '');
        writeFileSync(join(folder, `${dir}-${name}`), serializePage(page(title, text.slice(text.indexOf('\n---', 3) + 5))));
      }
    }
    const missed: string[] = [];
    for (const q of questions.filter((question) => labels[question.id])) {
      const hits = await fx.wiki.queries.search(OPERATOR, { q: q.q, limit: 5 });
      if (!hits.some((hit) => labels[q.id].includes(hit.pageId))) missed.push(q.id);
    }
    console.log(`knowledge trial: ${Object.keys(labels).length - missed.length} of ${Object.keys(labels).length} in the first five`);
    expect(missed).toEqual([]);
  }, 120_000);
});
