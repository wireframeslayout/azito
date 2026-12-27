import { useSyncExternalStore } from 'react';
import { isKeyboardOpen, subscribeToKeyboard } from '../lib/softKeyboard';
import { useIsMobile } from './useIsMobile';

/** ソフトキーボードが出ているか（モバイル時のみ。デスクトップでは常に false）。判定は `lib/softKeyboard.ts` の 1 か所で行う。 */
export function useVirtualKeyboard(): boolean {
  const isMobile = useIsMobile();
  const open = useSyncExternalStore(subscribeToKeyboard, isKeyboardOpen);
  return isMobile && open;
}
