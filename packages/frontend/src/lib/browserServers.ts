/** A browser runs on the hub itself or through an agent; a server reached by SSH alone has none. */
export function isBrowserCapable(server: { type: string }): boolean {
  return server.type === 'local' || server.type === 'agent';
}
