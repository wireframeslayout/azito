import { describe, expect, it } from 'vitest';
import { findSecrets } from './secretScan';

const level = (value: string): string[] => findSecrets([{ field: 'body', text: value }]).map((f) => f.certainty);
const HEX40 = '0123456789abcdef0123456789abcdef01234567';

describe('findSecrets', () => {
  it.each([
    `key is ghp_${'a1'.repeat(20)}`,
    `github_pat_${'a1'.repeat(20)}`,
    `AKIA${'A1'.repeat(8)}`,
    `AIza${'a1B'.repeat(11)}xy`,
    `sk-ant-${'a1'.repeat(20)}`,
    `azt.client.3.${'a1'.repeat(32)}`,
    '-----BEGIN OPENSSH PRIVATE KEY-----',
  ])('is certain about %s', (value) => {
    expect(level(value)).toEqual(['certain']);
  });

  it.each([
    'AZITO_UI_TOKEN=abcdef1234',
    'password: hunter2',
    'パスワード: hunter2',
    'パスワードは hunter2 です',
    'ｐａｓｓｗｏｒｄ：hunter2',
    'postgres://admin:p4ssw0rd@db/x',
    'Authorization: Bearer abc.def-123456',
    `value ${'a1'.repeat(32)}`,
    HEX40,
    `TOKEN=${HEX40}`,
  ])('asks a person about %s', (value) => {
    expect(level(value)).toEqual(['possible']);
  });

  it.each([
    'ハブは :3001 で動く',
    `fixed in commit ${HEX40}`,
    `コミット ${HEX40} で直した`,
    'Primary key: id',
    'keyboard: US',
    'AZITO_UI_TOKEN=<トークン>',
    'echo "AZITO_UI_TOKEN=$(openssl rand -hex 32)" >> .env',
    'token: ${AZITO_TOKEN}',
    'password: string',
    'API key:\n- first item',
    'トークン: 端末ごとに発行する',
    'see packages/server/src/modules/servers/transport/AgentEventStream.ts',
    'run `npm run dev`',
    'Bearer ${AZITO_TASK_TOKEN:-$AZITO_UI_TOKEN}',
    '"AZITO_UI_TOKEN": "your-token-here"',
    'トークンは `sessionStorage` に保存される',
    '`AZITO_UI_TOKEN` is auto-generated on first start',
  ])('leaves %s alone', (value) => {
    expect(level(value)).toEqual([]);
  });

  it('names the line and never the value', () => {
    expect(findSecrets([{ field: 'body', text: 'a\npassword: hunter2' }])).toEqual([{ field: 'body', line: 2, type: 'password_or_token', certainty: 'possible' }]);
  });
});
