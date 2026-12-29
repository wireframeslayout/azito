import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseConversationNotice, terminalNoticeText } from '@azito/shared';
import { azitoMessageReadCommand, localAzitoMessageScript } from './azitoMessageCommand';

const NODE = '/opt/azito/node';

describe('azitoMessageReadCommand', () => {
  it('builds a command the notice parser recognizes', () => {
    const id = '0b0e7c52-6a0f-4c1e-9a53-0d7f3a1f7a10';
    const command = azitoMessageReadCommand(process.execPath, localAzitoMessageScript(), id);
    expect(parseConversationNotice(terminalNoticeText(41, id, command))).toEqual({ fromNumber: 41, messageId: id });
  });

  it('builds a command that can be pasted into a shell, quoting the script path', () => {
    expect(azitoMessageReadCommand(NODE, '/opt/azito/harness/bin/azito-message.mjs', 'm-1')).toBe(
      '"/opt/azito/node" "/opt/azito/harness/bin/azito-message.mjs" read m-1',
    );
    expect(azitoMessageReadCommand(NODE, '/opt/azito hub/harness/bin/azito-message.mjs', 'm-1')).toBe(
      '"/opt/azito/node" "/opt/azito hub/harness/bin/azito-message.mjs" read m-1',
    );
  });

  it('gives no command when the script location is unknown or cannot be safely quoted', () => {
    expect(azitoMessageReadCommand(NODE, null, 'm-1')).toBeNull();
    expect(azitoMessageReadCommand('/opt/$HOME/node', '/opt/azito-message.mjs', 'm-1')).toBeNull();
    expect(azitoMessageReadCommand(NODE, '', 'm-1')).toBeNull();
    expect(azitoMessageReadCommand(NODE, '/opt/$HOME/azito-message.mjs', 'm-1')).toBeNull();
    expect(azitoMessageReadCommand(NODE, '/opt/`id`/azito-message.mjs', 'm-1')).toBeNull();
    expect(azitoMessageReadCommand(NODE, '/opt/"quoted"/azito-message.mjs', 'm-1')).toBeNull();
    expect(azitoMessageReadCommand(NODE, '/opt/back\\slash/azito-message.mjs', 'm-1')).toBeNull();
    expect(azitoMessageReadCommand(NODE, '/opt/line\nbreak/azito-message.mjs', 'm-1')).toBeNull();
  });

  it('locates the hub\'s own copy of the script', () => {
    expect(localAzitoMessageScript().endsWith(path.join('harness', 'bin', 'azito-message.mjs'))).toBe(true);
  });
});
