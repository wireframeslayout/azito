import { fetchWithToken } from '../../../api/client';
import { contractPath } from '../../../api/contractClient';

export type UiTokenAnswer = 'uiToken' | 'refused' | 'unreachable';

/** Whether the hub takes this as its UI token. */
export async function checkUiToken(token: string): Promise<UiTokenAnswer> {
  try {
    const response = await fetchWithToken(contractPath('GET /api/auth/me'), token);
    // A task's token is refused with 403; another device's is a valid sign-in, but not this one.
    if (response.status === 401 || response.status === 403) return 'refused';
    if (!response.ok) return 'unreachable';
    const self = await response.json() as { kind?: string };
    return self.kind === 'operator' ? 'uiToken' : 'refused';
  } catch {
    return 'unreachable';
  }
}
