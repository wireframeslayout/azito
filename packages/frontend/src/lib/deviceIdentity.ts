import type { ClientKind } from '../types/client';

const SYSTEMS: [RegExp, string][] = [
  [/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/Mac OS X/, 'Mac'], [/Linux/, 'Linux'],
];
// Order matters: Edge and Chrome both name Safari, Edge names Chrome.
const BROWSERS: [RegExp, string][] = [
  [/Edg\//, 'Edge'], [/Firefox\//, 'Firefox'], [/Chrome\/|CriOS\//, 'Chrome'], [/Safari\//, 'Safari'],
];

/** The name offered for this device when it registers itself; the person may change it. */
export function guessDevice(userAgent: string): { name: string; kind: ClientKind } {
  const system = SYSTEMS.find(([pattern]) => pattern.test(userAgent))?.[1];
  const browser = BROWSERS.find(([pattern]) => pattern.test(userAgent))?.[1];
  return {
    name: [system, browser].filter(Boolean).join(' '),
    kind: /Mobi|Android|iPhone|iPad/.test(userAgent) ? 'mobile' : 'browser',
  };
}
