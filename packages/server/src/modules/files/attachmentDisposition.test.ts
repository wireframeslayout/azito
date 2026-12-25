import { describe, it, expect } from 'vitest';
import Fastify from 'fastify';
import { attachmentDisposition } from './attachmentDisposition';

describe('attachmentDisposition', () => {
  it.each([
    ['report.txt', `attachment; filename="report.txt"; filename*=UTF-8''report.txt`],
    ['見積 (1).xlsx', `attachment; filename="__ (1).xlsx"; filename*=UTF-8''%E8%A6%8B%E7%A9%8D%20%281%29.xlsx`],
    ['a"b\\c.txt', `attachment; filename="a_b_c.txt"; filename*=UTF-8''a%22b%5Cc.txt`],
  ])('names %s', (name, expected) => {
    expect(attachmentDisposition(name)).toBe(expected);
  });

  it('can be sent as a header for a Japanese name', async () => {
    const app = Fastify();
    app.get('/', async (_request, reply) => reply.header('Content-Disposition', attachmentDisposition('資料.pdf')).send('x'));
    const res = await app.inject('/');
    expect([res.statusCode, res.headers['content-disposition']]).toEqual([200, `attachment; filename="__.pdf"; filename*=UTF-8''%E8%B3%87%E6%96%99.pdf`]);
  });
});
