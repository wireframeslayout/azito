import type { RouteResponse } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import { contractPathAt } from '../api/contractClient';
import type { SearchChat } from '../lib/globalSearch/searchIndex';
import { useApi } from './useApi';

/** The conversations the search palette can open. None where they cannot be listed (a read-only device). */
export function useSearchChats(): SearchChat[] {
  const { t } = useTranslation('chat');
  const { data } = useApi<RouteResponse<'GET /api/sessions'>>(contractPathAt('GET /api/sessions', '/sessions'));
  return Array.isArray(data)
    ? data.map((session) => ({
      id: session.id,
      number: session.number,
      projectId: session.projectId,
      title: session.title ?? t('untitled', { number: session.number }),
      untitled: session.title == null,
      activity: session.activity,
    }))
    : [];
}
