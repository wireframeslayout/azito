import { createContext, type ReactNode } from 'react';

/** Draws a thread's conversations for the tab that holds them; `isVisible`: whether the person sees that tab. */
export const ThreadChatContext = createContext<((isVisible: boolean) => ReactNode) | null>(null);
