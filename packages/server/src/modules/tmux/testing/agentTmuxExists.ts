// The real tmux client's "is the window there" for a test, over a transport that answers a failed command as an agent does:
// with the exit code, not by rejecting.
import type { ServerConfig } from '../../servers/Server';
import type { TransportFactory } from '../../servers/transport/TransportFactory';
import type { MuxRef } from '@azito/shared';
import { TmuxClient } from '../TmuxClient';

const agentHost = { name: 'agent', type: 'agent' } as ServerConfig;

/** `answer` says what tmux would print for a failed look at `window`; null when the window is there. */
export function agentTmuxExists(answer: (window: string) => string | null): (ref: MuxRef) => Promise<boolean> {
  const factory = {
    getTransport: () => ({
      execMux: async ({ args }: { args: string[] }) => {
        const stderr = answer(args.at(-1)!.split(':')[1]);
        return stderr === null ? { code: 0, stdout: '', stderr: '' } : { code: 1, stdout: '', stderr };
      },
    }),
  } as unknown as TransportFactory;
  const tmux = new TmuxClient(factory, '', '', '', '', '');
  return (ref) => tmux.windowExists(agentHost, ref);
}
