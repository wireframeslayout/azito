/** A project's slug names its mux session, so it holds only what such a name can. */
export function slugOfName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'project';
}

function isTaken(err: unknown, column: 'name' | 'slug'): boolean {
  const { code, message } = err as { code?: string; message?: string };
  return code === 'SQLITE_CONSTRAINT_UNIQUE' && message?.includes(`projects.${column}`) === true;
}

export const isSlugTaken = (err: unknown): boolean => isTaken(err, 'slug');
export const isNameTaken = (err: unknown): boolean => isTaken(err, 'name');

/**
 * Makes a project whose slug nobody named: the one of its name, else the first numbered one that is free. Each is tried by
 * writing it, so two made at once never take the same one.
 */
export function createWithFreeSlug(name: string, create: (slug: string) => number): number {
  const base = slugOfName(name);
  for (let number = 1; ; number += 1) {
    try {
      return create(number === 1 ? base : `${base}-${number}`);
    } catch (err) {
      if (!isSlugTaken(err)) throw err;
    }
  }
}
