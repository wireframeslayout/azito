import type { StepStart } from '../StepRuntime';
import { unknownVariables } from './stepPrompt';

export interface UnsupportedStep {
  code: 'harness_unsupported' | 'server_unsupported' | 'extra_args_unsupported' | 'unknown_variables';
  message: string;
  /** The harness, profile or variables it is about. */
  detail?: string;
}

/**
 * Why this build cannot carry a step out, or null. Asked before a run is started, so that it is not started, and again
 * before anything of a step is made.
 */
export function unsupportedStep(step: StepStart): UnsupportedStep | null {
  const { profile, target } = step;
  if (profile.harness !== 'claude') return { code: 'harness_unsupported', message: `${profile.harness} cannot carry out a step yet`, detail: profile.harness };
  if (target.server.type !== 'local' || target.server.isolationIntent) {
    return { code: 'server_unsupported', message: 'steps run on the hub\'s own server only' };
  }
  // A conversation takes no extra arguments: dropping them would start something else than the profile says.
  if (profile.extraArgs.length > 0) return { code: 'extra_args_unsupported', message: `the profile "${profile.name}" has extra arguments`, detail: profile.name };
  const unknown = unknownVariables(step);
  return unknown.length > 0 ? { code: 'unknown_variables', message: unknown.join(', '), detail: unknown.join(', ') } : null;
}
