// A runner that is not what the hub asked for, for the tests only: `foreignRunner.ts <mode> <spec file>`. `nameless`: one
// from before runners named their harness. `renamed`: one that names another. `stubborn`: a nameless one that does not end
// when the hub asks.
import net from 'net';
import { HARNESS_DRIVERS } from '../harness/harnessDrivers';
import { HubConnections } from '../HubConnection';
import { runSession } from '../runSession';

const [mode, specFile] = process.argv.slice(2);

const write = net.Socket.prototype.write;
net.Socket.prototype.write = function (this: net.Socket, data: unknown, ...rest: unknown[]) {
  let sent = data;
  if (typeof data === 'string' && data.startsWith('{"type":"welcome"')) {
    const welcome = JSON.parse(data) as { harness?: string };
    if (mode === 'renamed') welcome.harness = 'another';
    else delete welcome.harness;
    sent = `${JSON.stringify(welcome)}\n`;
  }
  return Reflect.apply(write, this, [sent, ...rest]) as boolean;
} as typeof write;

if (mode === 'stubborn') {
  const hubs = HubConnections.prototype as unknown as { handle(socket: net.Socket, message: { type: string }): void };
  const { handle } = hubs;
  hubs.handle = function (socket, message) {
    if (message.type !== 'shutdown') handle.call(this, socket, message);
  };
}

void runSession(specFile, HARNESS_DRIVERS).then(() => process.exit(0));
