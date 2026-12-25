// The wiki reads and writes only its own folders and files: no link and no junction, at any step.
import fs from 'node:fs';
import path from 'node:path';
import { WikiError } from './wikiTypes';

const samePath = (a: string, b: string): boolean => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

const unsafe = (): WikiError => new WikiError(409, 'unsafe_path', 'A link stands where a folder or file of the wiki should be. Remove it to use the wiki.');

/**
 * Checks the root and every existing step of `relativePath`: not a link, and really where its name says (which also catches
 * the reparse points `lstat` does not call links). Returns the full path.
 */
export function ownPath(root: string, relativePath: string): string {
  const parent = path.dirname(root);
  if (!fs.existsSync(parent)) return path.join(root, relativePath);
  let current = root;
  let real = path.join(fs.realpathSync.native(parent), path.basename(root));
  for (const segment of ['', ...relativePath.split('/').filter((s) => s !== '')]) {
    if (segment) {
      current = path.join(current, segment);
      real = path.join(real, segment);
    }
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return path.join(root, relativePath);
    if (stat.isSymbolicLink() || !samePath(fs.realpathSync.native(current), real)) throw unsafe();
  }
  return current;
}
