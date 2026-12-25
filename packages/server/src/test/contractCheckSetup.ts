// Every test that serves a route of the contract also holds its answers against the contract (the check of
// shared/http/contractCheck.ts, installed wherever registerRoute is used): an answer the contract does not describe,
// a field it forgot included, fails the test that produced it.
import { afterEach, expect, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { ContractViolation } from '../shared/http/contractCheck';

const state = vi.hoisted(() => ({ violations: [] as ContractViolation[], installed: new WeakSet<object>() }));

vi.mock('../shared/http/registerRoute', async (importOriginal) => {
  const original = await importOriginal<typeof import('../shared/http/registerRoute')>();
  const { installContractCheck } = await import('../shared/http/contractCheck.js');
  const registerRoute = (fastify: FastifyInstance, ...rest: unknown[]) => {
    if (!state.installed.has(fastify)) {
      state.installed.add(fastify);
      installContractCheck(fastify, (violation) => state.violations.push(violation));
    }
    (original.registerRoute as (...args: unknown[]) => void)(fastify, ...rest);
  };
  return { ...original, registerRoute };
});

// Only what was answered: what a route accepts beyond the contract is loose input a test may send on purpose.
afterEach(() => {
  expect(state.violations.splice(0).filter((violation) => violation.part === 'response')).toEqual([]);
});
