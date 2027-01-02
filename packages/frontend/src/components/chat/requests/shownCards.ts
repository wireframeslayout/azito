import { createContext, useContext, useEffect } from 'react';

/** Told to whatever holds a conversation: the cards of these requests are on screen, until the returned call. */
export const ShownCardsContext = createContext<((requestIds: readonly number[]) => () => void) | null>(null);

export function useShownCardsReport(requestIds: readonly number[]): void {
  const report = useContext(ShownCardsContext);
  const ids = requestIds.join();
  useEffect(() => (report && ids !== '' ? report(ids.split(',').map(Number)) : undefined), [report, ids]);
}
