import { describe, expect, it } from 'vitest';
import { mapAppError } from '../../app/mapAppError';
import type { TaskStatus } from '../tasks/TaskStatus';
import { RUN_ENGINE_UNSUPPORTED_CODE, RunEngineUnsupportedError, assertLegacyContinuation, assertLegacyStart } from './runEngine';

const WORKING_STATUSES: readonly TaskStatus[] = ['running', 'in_progress', 'waiting_input', 'phase_review', 'pending_approval'];
const FINISHED_STATUSES: readonly TaskStatus[] = ['review', 'failed', 'done', 'archived'];

describe('the current execution path keeps its hands off steps runs', () => {
  it('refuses to continue any steps run, started or not', () => {
    expect(() => assertLegacyContinuation({ id: 7, runEngine: 'legacy' })).not.toThrow();
    expect(() => assertLegacyContinuation({ id: 7, runEngine: 'steps' })).toThrow(RunEngineUnsupportedError);
    try {
      assertLegacyContinuation({ id: 7, runEngine: 'steps' });
    } catch (err) {
      expect(err).toBeInstanceOf(RunEngineUnsupportedError);
      expect(err).toMatchObject({ taskId: 7, engine: 'steps' });
    }
  });

  it('starts over a legacy run, whatever its state', () => {
    for (const status of [...WORKING_STATUSES, ...FINISHED_STATUSES]) {
      expect(() => assertLegacyStart({ id: 1, runEngine: 'legacy', runStarted: true, status })).not.toThrow();
      expect(() => assertLegacyStart({ id: 1, runEngine: 'legacy', runStarted: false, status })).not.toThrow();
    }
  });

  it('refuses a steps run that has not begun, also when its status reads as finished', () => {
    expect(() => assertLegacyStart({ id: 1, runEngine: 'steps', runStarted: false, status: 'open' })).toThrow(RunEngineUnsupportedError);
    for (const status of FINISHED_STATUSES) {
      expect(() => assertLegacyStart({ id: 1, runEngine: 'steps', runStarted: false, status })).toThrow(RunEngineUnsupportedError);
    }
  });

  it('refuses a steps run that is still working', () => {
    for (const status of WORKING_STATUSES) {
      expect(() => assertLegacyStart({ id: 1, runEngine: 'steps', runStarted: true, status })).toThrow(RunEngineUnsupportedError);
      expect(() => assertLegacyStart({ id: 1, runEngine: 'steps', runStarted: false, status })).toThrow(RunEngineUnsupportedError);
    }
  });

  it('lets a new legacy run start after a steps run has ended', () => {
    for (const status of FINISHED_STATUSES) {
      expect(() => assertLegacyStart({ id: 1, runEngine: 'steps', runStarted: true, status })).not.toThrow();
    }
  });

  it('maps the refusal to 409 run_engine_unsupported', () => {
    const error = new RunEngineUnsupportedError(7, 'steps');
    expect(mapAppError(error)).toEqual({
      status: 409,
      body: { error: error.message, code: RUN_ENGINE_UNSUPPORTED_CODE },
    });
  });
});
