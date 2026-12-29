import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { paths } from '../../../paths';
import type { NewThreadRequest } from './openRequest';

/** Asks the new screen for the form of a new thread, from wherever one is. */
export function useOpenNewThread(): (request: NewThreadRequest) => void {
  const navigate = useNavigate();
  return useCallback((request) => navigate(paths.root(), { state: { openNewThread: request } }), [navigate]);
}
