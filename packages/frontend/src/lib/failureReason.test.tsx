import { beforeAll, expect, it } from 'vitest';
import i18n from '../i18n';
import { failureOf } from './failureReason';

beforeAll(async () => { await i18n.changeLanguage('ja'); });

it.each([
  ['agent_unreachable', 'エージェントサーバーに接続できません'],
  ['agent_outdated', 'agent が古いため更新が必要'],
  ['mux_driver_unavailable', 'ターミナル方式を利用できません'],
  ['some_new_code', 'ハブが操作を受け付けませんでした（some_new_code）'],
])('words the code %s', async (code, text) => {
  await expect(failureOf(Promise.resolve({ error: code }))).resolves.toBe(text);
});

it('leaves a reason already in words as it is', async () => {
  await expect(failureOf(Promise.resolve({ error: 'Server not found' }))).resolves.toBe('Server not found');
  await expect(failureOf(Promise.resolve({ error: 'agent_close_group_failed', message: 'request failed with status 500' }))).resolves.toBe('request failed with status 500');
});

it.each([
  ['misao', 'daemon_unreachable', 'misao デーモンに接続できません'],
  ['misao', 'protocol_incompatible', 'misao デーモンのバージョンがこのハブと合いません'],
  ['misao', 'not_installed', 'このサーバーには misao が入っていません'],
  ['tmux', 'not_installed', 'tmux が入っていません'],
  ['tmux', 'unsupported_os', 'tmux を利用できません'],
  ['tmux', 'daemon_unreachable', 'tmux を利用できません'],
])('words an unavailable %s mux (%s) by what it says', async (kind, reason, text) => {
  await expect(failureOf(Promise.resolve({ error: 'mux_driver_unavailable', kind, reason }))).resolves.toBe(text);
});
