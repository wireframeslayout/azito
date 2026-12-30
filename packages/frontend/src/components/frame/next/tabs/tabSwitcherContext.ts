import { createContext } from 'react';

/** Opens the list of the tabs of the set that the content is in. */
export const TabSwitcherContext = createContext<(() => void) | undefined>(undefined);
