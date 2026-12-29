import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { paths } from '../../../paths';
import type { ActionsRequest } from './openRequest';

/** Asks the new screen for the tab of the list of actions, from wherever one is. */
export function useOpenActions(): (request: ActionsRequest) => void {
  const navigate = useNavigate();
  return useCallback((request) => navigate(paths.root(), { state: { openActions: request } }), [navigate]);
}
