import { beforeAll, expect, it } from 'vitest';
import i18n from '../i18n';
import { failureOf } from './apiResult';

beforeAll(async () => { await i18n.changeLanguage('ja'); });

it.each([
  ['agent_unreachable', 'エージェントサーバーに接続できません'],
  ['agent_outdated', 'agent が古いため更新が必要'],
  ['mux_driver_unavailable', 'misao デーモンに接続できません'],
  ['some_new_code', 'ハブが操作を受け付けませんでした（some_new_code）'],
])('words the code %s', async (code, text) => {
  await expect(failureOf(Promise.resolve({ error: code }))).resolves.toBe(text);
});

it('leaves a reason already in words as it is', async () => {
  await expect(failureOf(Promise.resolve({ error: 'Server not found' }))).resolves.toBe('Server not found');
  await expect(failureOf(Promise.resolve({ error: 'agent_close_group_failed', message: 'request failed with status 500' }))).resolves.toBe('request failed with status 500');
});
