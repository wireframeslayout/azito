import { useEffect, useRef } from 'react';

/** Calls `onSeenAgain` each time what was out of sight is seen again; not the first time it is seen. */
export function useSeenAgain(isSeen: boolean, onSeenAgain: () => void): void {
  const wasSeen = useRef(isSeen);
  useEffect(() => {
    if (isSeen && !wasSeen.current) onSeenAgain();
    wasSeen.current = isSeen;
  }, [isSeen]);
}
