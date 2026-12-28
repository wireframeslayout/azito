import type { HostPathApi } from '@azito/shared';
import { joinRelative } from './serverPath';

/** The `@` search answers paths from the folder with `/`; the agent is given the host's own form. */
export function toHostFilePaths(pathApi: HostPathApi | null, files: string[]): string[] {
  return !pathApi || pathApi.sep === '/' ? files : files.map((path) => joinRelative(pathApi, '.', path));
}
