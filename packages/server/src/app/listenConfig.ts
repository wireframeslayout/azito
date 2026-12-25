/** Where the hub listens: `PORT` and `AZITO_BIND`, resolved once. A bind to every address is refused. */
export function resolveListenConfig(env: NodeJS.ProcessEnv): { port: number; host: string } {
  const host = env.AZITO_BIND ?? '127.0.0.1';
  if (host === '0.0.0.0' || host === '::') throw new Error('AZITO_BIND must not be 0.0.0.0 or :: — bind to 127.0.0.1');
  return { port: parseInt(env.PORT || '3001', 10), host };
}
