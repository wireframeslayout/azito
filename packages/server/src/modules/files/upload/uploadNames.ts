import type { HostPlatform } from '../../../shared/os/hostEnv';
import { isGitDirectoryName } from '../../git/gitPath';

/** Names Windows gives to devices, with or without an extension. */
const WINDOWS_DEVICE_NAME = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i;
const WINDOWS_FORBIDDEN = /[<>:"|?*\\]/;
const CONTROL_CHARACTER = /[\x00-\x1f\x7f]/;

export type NameRejection = 'invalid_name' | 'git';

/** Why one segment of an uploaded path cannot be a name on the host, or null. */
export function rejectedSegment(platform: HostPlatform, segment: string): NameRejection | null {
  if (segment === '' || segment === '.' || segment === '..' || CONTROL_CHARACTER.test(segment)) return 'invalid_name';
  if (platform === 'win32' && (WINDOWS_FORBIDDEN.test(segment) || WINDOWS_DEVICE_NAME.test(segment) || /[. ]$/.test(segment))) return 'invalid_name';
  return isGitDirectoryName(platform, segment) ? 'git' : null;
}

/** The segments of a path relative to the destination (always written with `/`), or why it is refused. */
export function uploadSegments(platform: HostPlatform, relativePath: string): { segments: string[] } | { rejection: NameRejection } {
  const segments = relativePath.split('/');
  for (const segment of segments) {
    const rejection = rejectedSegment(platform, segment);
    if (rejection) return { rejection };
  }
  return { segments };
}

/** `name.ext`, then `name (2).ext`, `name (3).ext`… A leading dot starts a name, not an extension. */
export function numberedName(name: string, number: number): string {
  if (number < 2) return name;
  const dot = name.lastIndexOf('.');
  const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  return `${stem} (${number})${extension}`;
}

/** The key under which the host's filesystem considers two names the same (win32 and darwin usually ignore case). */
export function sameNameKey(platform: HostPlatform, name: string): string {
  return platform === 'linux' ? name : name.normalize('NFC').toLowerCase();
}
