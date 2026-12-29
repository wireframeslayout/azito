/** Told of a row or item that cannot be read. */
export type Unreadable = (id: number, err: unknown) => void;

/** Reads each row by itself, so that one that cannot be read is left out and hides none of the others. */
export function readEach<R extends { id: number }, T>(rows: R[], read: (row: R) => T, unreadable: Unreadable): T[] {
  return rows.flatMap((row) => {
    try {
      return [read(row)];
    } catch (err) {
      unreadable(row.id, err);
      return [];
    }
  });
}

/** Warns once for each ID, with the name of the error only: its message could quote what the row holds. */
export function unreadableWarner(what: string, warn: (message: string) => void): Unreadable {
  const told = new Set<number>();
  return (id, err) => {
    if (told.has(id)) return;
    told.add(id);
    warn(`${what} ${id} cannot be read (${err instanceof Error ? err.name : typeof err})`);
  };
}
