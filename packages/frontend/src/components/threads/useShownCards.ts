import { useCallback, useRef, useState, type RefObject } from 'react';

export interface ShownCards {
  /** The requests whose cards are on screen, each with the number of places that draw it; current as it is read. */
  live: RefObject<ReadonlyMap<number, number>>;
  /** Another number whenever `live` has changed. */
  version: number;
  /** What the conversations are given (`ShownCardsContext`). */
  report: (requestIds: readonly number[]) => () => void;
}

/** The cards the conversations of a thread have on screen, as they tell it. */
export function useShownCards(): ShownCards {
  const live = useRef(new Map<number, number>());
  const [version, setVersion] = useState(0);
  const report = useCallback((requestIds: readonly number[]) => {
    const add = (step: 1 | -1) => {
      for (const id of requestIds) {
        const places = (live.current.get(id) ?? 0) + step;
        if (places > 0) live.current.set(id, places);
        else live.current.delete(id);
      }
      setVersion((now) => now + 1);
    };
    add(1);
    return () => add(-1);
  }, []);
  return { live, version, report };
}
