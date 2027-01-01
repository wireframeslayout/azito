// Where the reading of each automation's issues goes on, and where it has to return to once there is room for what it
// passed over. Memory only, of the settings and approval it was read for.

/** What an issue takes room among: those a person is asked about, or those started without one. */
export type RoomKind = 'toAsk' | 'toStart';

/** An issue that was passed over for lack of room. */
export interface LeftBehind {
  page: number;
  kind: RoomKind;
}

interface Place {
  since: string;
  /** Where the next read goes on. */
  next: number;
  /** The first page with an issue left behind, and what there was no room for. */
  back: { page: number; kinds: ReadonlySet<RoomKind> } | null;
}

export interface ReadOutcome {
  from: number;
  /** Where the read stopped; null when it came to the end. */
  resume: number | null;
  left: LeftBehind[];
}

export class ReadPlaces {
  private readonly places = new Map<number, Place>();

  from(id: number, since: string, free: Record<RoomKind, number>): number {
    const place = this.of(id, since);
    if (!place) return 1;
    const { back, next } = place;
    return back && [...back.kinds].some((kind) => free[kind] > 0) ? back.page : next;
  }

  keep(id: number, since: string, { from, resume, left }: ReadOutcome): void {
    const before = this.of(id, since)?.back ?? null;
    // A read that went over the page says again what it left there; one that did not says nothing of it.
    const wentOver = before !== null && from <= before.page && (resume === null || resume > before.page);
    const still = before && !wentOver ? [...before.kinds].map((kind) => ({ page: before.page, kind })) : [];
    const behind = [...still, ...left];
    const back = behind.length === 0 ? null
      : { page: Math.min(...behind.map(({ page }) => page)), kinds: new Set(behind.map(({ kind }) => kind)) };
    if (resume === null && !back) this.places.delete(id);
    else this.places.set(id, { since, next: resume ?? 1, back });
  }

  forget(id: number): void {
    this.places.delete(id);
  }

  private of(id: number, since: string): Place | null {
    const place = this.places.get(id);
    return place?.since === since ? place : null;
  }
}
