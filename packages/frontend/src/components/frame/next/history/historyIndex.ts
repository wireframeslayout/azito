/** Where in the history the current entry is, as the router counts it. */
export const historyIndex = (): number => (window.history.state as { idx?: number } | null)?.idx ?? 0;
