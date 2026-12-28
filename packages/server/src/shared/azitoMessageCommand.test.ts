import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { azitoMessageReadCommand, localAzitoMessageScript } from './azitoMessageCommand';

const NODE = '/opt/azito/node';

describe('azitoMessageReadCommand', () => {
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
