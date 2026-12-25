/** The model, effort and permissions last used for a new chat, offered again. */
export interface ChatDefaults {
  model: string;
  effort: '' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  permissionMode: 'bypassPermissions' | 'default';
}

const KEY = 'azito:chat-defaults';
const INITIAL: ChatDefaults = { model: '', effort: '', permissionMode: 'bypassPermissions' };

export function loadChatDefaults(): ChatDefaults {
  try {
    return { ...INITIAL, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<ChatDefaults>) };
  } catch {
    return INITIAL;
  }
}

export function saveChatDefaults(value: ChatDefaults): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(value));
  } catch { /* a preference only */ }
}
