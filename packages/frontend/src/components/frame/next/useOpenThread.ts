import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { paths } from '../../../paths';
import type { ThreadRequest } from './openRequest';

/** Asks the new screen for a thread's tab. Not a project's URL: a thread may have none. */
export function useOpenThread(): (request: ThreadRequest) => void {
  const navigate = useNavigate();
  return useCallback((request) => navigate(paths.root(), { state: { openThread: request } }), [navigate]);
}
