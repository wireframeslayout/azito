// A network between the hub and the test agent that can be taken away: `cut` closes what is open and refuses the rest,
// `freeze` keeps the connections open and carries nothing (a half-open link), `restore` brings it back.
import * as net from 'net';

export interface FaultyNetwork {
  port: number;
  cut(): void;
  freeze(): void;
  restore(): void;
  close(): void;
}

export async function faultyNetwork(target: number): Promise<FaultyNetwork> {
  let state: 'up' | 'cut' | 'frozen' = 'up';
  const open = new Set<net.Socket>();
  const server = net.createServer((from) => {
    if (state === 'cut') return void from.destroy();
    const to = net.connect(target, '127.0.0.1');
    for (const [a, b] of [[from, to], [to, from]]) {
      open.add(a);
      // What is sent while frozen is lost: the connection does not carry on where it stopped.
      a.on('data', (chunk) => { if (state !== 'frozen') b.write(chunk); });
      a.on('error', () => undefined);
      a.once('close', () => {
        open.delete(a);
        if (state !== 'frozen') b.destroy();
      });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const dropAll = (): void => { for (const socket of open) socket.destroy(); };
  return {
    port: (server.address() as net.AddressInfo).port,
    cut: () => { state = 'cut'; dropAll(); },
    freeze: () => { state = 'frozen'; },
    restore: () => {
      if (state === 'frozen') dropAll();
      state = 'up';
    },
    close: () => { dropAll(); server.close(); },
  };
}
