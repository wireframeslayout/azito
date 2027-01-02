import type { TabKindName } from './tabTypes';

/**
 * Whether a tab's saved name is made from what a `read` device may not see (what was said in a conversation, a page open in
 * a browser), and so does not keep.
 */
export const TAB_TITLE_IS_PRIVATE: Record<TabKindName, boolean> = {
  chat: true,
  thread: true,
  file: false,
  'storage-file': false,
  diff: false,
  git: false,
  actions: false,
  'thread-actions': false,
  'automation-fires': false,
  conversations: false,
  'new-chat': false,
  'thread-archive': false,
  references: false,
  activity: false,
  workflow: false,
  files: false,
  'new-thread': false,
  // Numbers only, and a title that names no automation.
  automation: false,
  project: false,
  browser: true,
  terminal: true,
};
