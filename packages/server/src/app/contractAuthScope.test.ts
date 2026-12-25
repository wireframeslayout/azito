import { describe, it, expect } from 'vitest';
import { contract, parseRouteKey, type RouteDefinition, type RouteKey } from '@azito/contract';
import { needsApiToken } from './apiAuthScope';

describe('selfAuthenticated in the contract', () => {
  it('marks exactly the routes the auth hook lets through without a token', () => {
    const differing = Object.entries(contract as Record<string, RouteDefinition>).filter(([key, definition]) => {
      const { path } = parseRouteKey(key as RouteKey);
      return Boolean(definition.selfAuthenticated) === needsApiToken({ url: path, routeOptions: { url: path } });
    });
    expect(differing.map(([key]) => key)).toEqual([]);
  });
});
