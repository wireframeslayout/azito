import { describe, expect, it } from 'vitest';
import { isClientReadRoute, listClientReadRoutes } from './clientReadRoutes';

describe('client read routes', () => {
  // Written out, so that opening a route to read clients shows as a change here too.
  it('are exactly these', () => {
    expect(listClientReadRoutes().sort()).toEqual([
      '/api/agent-activity', '/api/operations', '/api/projects', '/api/projects/:id', '/api/projects/:id/servers',
      '/api/projects/:id/windows', '/api/servers', '/api/servers/:name', '/api/servers/:name/resources', '/api/servers/:name/sessions',
      '/api/servers/:name/status', '/api/servers/resources', '/api/tasks', '/api/tasks/:id', '/api/tasks/:id/runs', '/api/tasks/:id/windows', '/api/unit-types',
      '/api/units', '/api/units/:id', '/api/usage', '/api/windows/activity-status', '/api/windows/pane-loading-state',
    ]);
  });

  it('allows reading methods on listed patterns only', () => {
    expect(isClientReadRoute('GET', '/api/tasks/:id')).toBe(true);
    expect(isClientReadRoute('HEAD', '/api/tasks/:id')).toBe(true);
    expect(isClientReadRoute('DELETE', '/api/tasks/:id')).toBe(false);
    expect(isClientReadRoute('GET', '/api/tasks/:id/logs')).toBe(false);
    expect(isClientReadRoute('GET', undefined)).toBe(false);
  });
});
