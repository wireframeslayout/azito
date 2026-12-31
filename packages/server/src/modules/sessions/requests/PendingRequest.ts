import type { RequestKind } from '../../../shared/sessionRunner/harness/HarnessEvents';
import type { SessionAllowanceItem } from './sessionAllowance';

export type { RequestKind };

/** `answered`: written down and not yet known to be with claude. */
export type RequestState = 'open' | 'answered' | 'delivered' | 'expired';

export interface Question {
  question: string;
  header?: string;
  multiSelect?: boolean;
  options: { label: string; description?: string; preview?: string }[];
}

export interface PendingRequest {
  id: number;
  sessionId: number;
  turnId: number | null;
  generation: number;
  runnerInstance: number;
  /** claude's ID of the request. */
  requestId: string;
  kind: RequestKind;
  tool: string;
  /** What was asked (a question's `questions`, a tool's input); null once the request is closed. */
  input: Record<string, unknown> | null;
  suggestions: Record<string, unknown>[];
  /** What goes to claude, from the answer until it is there. */
  response: Record<string, unknown> | null;
  state: RequestState;
  /** Why it expired. */
  reason: string | null;
  createdAt: string;
  answeredAt: string | null;
}

/** A request that waits for the user, with the thread, project and harness of its conversation. */
export type OpenRequest = PendingRequest & { taskId: number | null; projectId: number; harness: string };

export type Answer =
  | { action: 'answer'; answers: { selected: string[]; text?: string }[] }
  | { action: 'allow'; scope: 'once' | 'session' }
  | { action: 'deny'; message?: string };

/** What the API shows of a request. */
export interface RequestView {
  id: number;
  turnId: number | null;
  kind: RequestKind;
  tool: string;
  input: Record<string, unknown> | null;
  state: RequestState;
  reason: string | null;
  /** Whether "allow for this conversation" can be chosen. */
  canAllowForSession: boolean;
  /** What that would allow; null when it cannot be said, and then it is not to be offered. */
  sessionAllowance: SessionAllowanceItem[] | null;
  createdAt: string;
  answeredAt: string | null;
}
