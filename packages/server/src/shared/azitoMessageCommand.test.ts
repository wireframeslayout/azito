import { describe, expect, it } from 'vitest';
import { azitoMessageReadCommand, localAzitoMessageScript } from './azitoMessageCommand';

describe('azitoMessageReadCommand', () => {
  it('builds a command that can be pasted into a shell, quoting the script path', () => {
    expect(azitoMessageReadCommand('/opt/azito/harness/bin/azito-message.mjs', 'm-1')).toBe(
      'node "/opt/azito/harness/bin/azito-message.mjs" read m-1',
    );
    expect(azitoMessageReadCommand('/opt/azito hub/harness/bin/azito-message.mjs', 'm-1')).toBe(
      'node "/opt/azito hub/harness/bin/azito-message.mjs" read m-1',
    );
  });

  it('gives no command when the script location is unknown or cannot be safely quoted', () => {
    expect(azitoMessageReadCommand(null, 'm-1')).toBeNull();
    expect(azitoMessageReadCommand('', 'm-1')).toBeNull();
    expect(azitoMessageReadCommand('/opt/$HOME/azito-message.mjs', 'm-1')).toBeNull();
    expect(azitoMessageReadCommand('/opt/`id`/azito-message.mjs', 'm-1')).toBeNull();
    expect(azitoMessageReadCommand('/opt/"quoted"/azito-message.mjs', 'm-1')).toBeNull();
    expect(azitoMessageReadCommand('/opt/back\\slash/azito-message.mjs', 'm-1')).toBeNull();
    expect(azitoMessageReadCommand('/opt/line\nbreak/azito-message.mjs', 'm-1')).toBeNull();
  });

  it('locates the hub\'s own copy of the script', () => {
    expect(localAzitoMessageScript().endsWith('/harness/bin/azito-message.mjs')).toBe(true);
  });
});
