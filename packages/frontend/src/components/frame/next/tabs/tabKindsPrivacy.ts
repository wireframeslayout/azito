import type { TabKindName } from './tabTypes';

/** Whether a tab's saved name is made from what was said in a conversation, which a `read` device does not keep. */
export const TAB_TITLE_IS_PRIVATE: Record<TabKindName, boolean> = {
  chat: true,
  thread: true,
  file: false,
  'storage-file': false,
  diff: false,
  git: false,
  actions: false,
  conversations: false,
  'new-chat': false,
  'thread-archive': false,
  references: false,
  activity: false,
  files: false,
  'new-thread': false,
};
