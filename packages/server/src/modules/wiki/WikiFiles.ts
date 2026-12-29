import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { isValidPageId } from './pageFormat';
import { replaceFile } from '../../shared/fs/replaceFile';
import { ownPath } from './wikiPaths';

const EXTENSION = '.md';
export const TEMP_PREFIX = '.tmp-';

export function pagePath(folder: string, pageId: string): string {
  return `${folder}/${pageId}${EXTENSION}`;
}

/** The page files under the wiki root. Paths are relative and `/`-separated, as git takes them. */
export class WikiFiles {
  constructor(readonly root: string) {}

  read(relativePath: string): string | null {
    const file = ownPath(this.root, relativePath);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile()) return null;
    return fs.readFileSync(file, 'utf-8');
  }

  /** Replaces the file in one step; null deletes it. */
  write(relativePath: string, content: string | null): void {
    const file = ownPath(this.root, relativePath);
    if (content === null) {
      fs.rmSync(file, { force: true });
      return;
    }
    const folder = path.dirname(file);
    fs.mkdirSync(folder, { recursive: true });
    const temp = path.join(folder, `${TEMP_PREFIX}${randomBytes(6).toString('hex')}`);
    fs.writeFileSync(temp, content, { flag: 'wx' });
    replaceFile(temp, file);
  }

  listPageIds(folder: string): string[] {
    const dir = ownPath(this.root, folder);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(EXTENSION))
      .map((entry) => entry.name.slice(0, -EXTENSION.length))
      .filter(isValidPageId);
  }
}
