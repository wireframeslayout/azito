import type { Wiring } from '../app/wiring';

/**
 * A Wiring whose every member can be read, called and constructed with, and does nothing: enough for buildServer to
 * register its routes (no request is ever sent). The few values it reads for real are given.
 */
export function stubWiring(given: Record<string, unknown> = {}): Wiring {
  const stub = (): unknown => new Proxy(function () {}, {
    // Not a thenable, so awaiting a stubbed call ends.
    get: (_target, key) => (key === 'then' ? undefined : key === Symbol.iterator ? [][Symbol.iterator].bind([]) : stub()),
    apply: () => stub(),
  });
  const values: Record<string, unknown> = {
    uiToken: 'a'.repeat(64),
    webhookToken: 'b'.repeat(64),
    mediaSigningKey: Buffer.alloc(32),
    harnessPrefix: '',
    scopedAuthEnabled: false,
    ...given,
  };
  return new Proxy(values, {
    get: (target, key) => (typeof key === 'string' && key in target ? target[key] : stub()),
  }) as unknown as Wiring;
}
