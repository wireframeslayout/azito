// What a run snapshot is built from, and what can be wrong with that.
import type { ExecutionProfile } from '../../profiles/ExecutionProfile';
import type { BatchProblem } from '../batchRules';
import type { WorkflowLookup } from '../WorkflowLoader';

export type SkillLookup =
  | { kind: 'found'; layer: string; body: string; dir: string }
  | { kind: 'not_found' }
  | { kind: 'broken'; message: string }
  | { kind: 'unreadable'; message: string };

export interface RunSnapshotSources {
  workflow(name: string, projectId: number | null): WorkflowLookup;
  profile(name: string): ExecutionProfile | null;
  skill(name: string): SkillLookup;
  module(name: string): string | null;
}

export type RunSnapshotProblemCode =
  | BatchProblem['code']
  | 'items_not_allowed'
  | 'workflow_not_found'
  | 'workflow_broken'
  | 'profile_not_found'
  | 'skill_not_found'
  | 'skill_broken'
  | 'skill_unreadable'
  | 'module_not_found'
  | 'too_large'
  | 'conversation_profiles'
  | 'target_invalid';

export interface RunSnapshotProblem {
  stepId: string | null;
  code: RunSnapshotProblemCode;
  name: string;
  message: string;
  /** The sub-thread the problem is one of. */
  threadId?: number;
}
