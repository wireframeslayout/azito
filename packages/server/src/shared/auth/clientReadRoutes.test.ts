import { describe, expect, it } from 'vitest';
import { contract, parseRouteKey, type RouteDefinition, type RouteKey } from '@azito/contract';
import { isClientReadRoute, listClientReadRoutes } from './clientReadRoutes';

describe('client read routes', () => {
  // The list opens the routes; the contract only says so (`clientRead`). Neither may say what the other does not.
  // (That every listed route exists is checked on the assembled server: app/contractRatchet.test.ts.)
  it('agree with the clientRead of the contract, for every route written there', () => {
    const differing = Object.entries(contract as Record<string, RouteDefinition>).filter(([key, definition]) => {
      const { method, path } = parseRouteKey(key as RouteKey);
      return Boolean(definition.clientRead) !== isClientReadRoute(method, path);
    });
    expect(differing.map(([key]) => key)).toEqual([]);
  });

  it('allows reading methods on listed patterns only', () => {
    expect(isClientReadRoute('GET', '/api/tasks/:id')).toBe(true);
    expect(isClientReadRoute('HEAD', '/api/tasks/:id')).toBe(true);
    expect(isClientReadRoute('DELETE', '/api/tasks/:id')).toBe(false);
    expect(isClientReadRoute('GET', '/api/tasks/:id/logs')).toBe(false);
    expect(isClientReadRoute('GET', undefined)).toBe(false);
  });
});
