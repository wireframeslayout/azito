import { expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { buildServer } from './buildServer';
import { stubWiring } from '../test/stubWiring';

vi.mock('../shared/releaseInfo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../shared/releaseInfo')>()),
  resolveRoot: () => '/nonexistent-azito-root',
}));

/** A stubbed member of the wiring with one of its methods replaced. */
function member(name: 'heldAnswers' | 'wiki' | 'sessions', method: string, replaced: () => unknown): object {
  return new Proxy(stubWiring()[name], { get: (target, key) => (key === method ? replaced : Reflect.get(target, key)) });
}

// Stopped later, a held answer to the wiki would fail against a closed wiki and come back as returned.
it('stops the held answers before the wiki is closed and the conversations are stopped', async () => {
  const order: string[] = [];
  const app = Fastify({ exposeHeadRoutes: false });
  await buildServer(app, stubWiring({
    heldAnswers: member('heldAnswers', 'stop', () => { order.push('held answers'); }),
    wiki: member('wiki', 'close', async () => { order.push('wiki'); }),
    sessions: member('sessions', 'stop', async () => { order.push('conversations'); }),
  }), 0);
  await app.ready();
  await app.close();
  expect(order[0]).toBe('held answers');
  expect(order).toEqual(expect.arrayContaining(['wiki', 'conversations']));
});
