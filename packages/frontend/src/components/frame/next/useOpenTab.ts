import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { paths } from '../../../paths';
import type { TabData, TabKindName } from './tabs/tabTypes';

/** Asks the new screen for a tab of that kind, from wherever one is. */
export function useOpenTab(): <K extends TabKindName>(kind: K, data: TabData[K], options?: { focus: boolean }) => void {
  const navigate = useNavigate();
  return useCallback((kind, data, options) => navigate(paths.root(), { state: { openTab: { kind, data, ...options } } }), [navigate]);
}
