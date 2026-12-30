import type { TabData } from '../tabs/tabTypes';

export const gitTabId = (data: TabData['git']): string =>
  (data.serverName === undefined || data.path === undefined ? `git:new:${data.threadId}` : `git:${data.serverName}:${data.path}`);

export const diffTabId = (data: TabData['diff']): string => {
  if (data.serverName === undefined || data.path === undefined) return `diff:new:${data.threadId}`;
  return `diff:${data.serverName}:${data.path}:${data.commit ? `commit:${data.commit}` : data.baseBranch || 'HEAD'}`;
};
