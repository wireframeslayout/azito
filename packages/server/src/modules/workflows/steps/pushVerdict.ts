import type { StepFiles } from '@azito/contract';
import type { PrOtherBase } from '@azito/shared';
/** What the agent still has to do before its push step is done. */
export type PushLack =
  | { kind: 'uncommitted'; files: number }
  /** New files nobody has said anything about: the first of `total` are named. Said once, and then nothing waits for them. */
  | { kind: 'untracked'; names: string[]; total: number }
  | { kind: 'not_pushed' }
  /** Only where the hub has no key to open one with. `content`: what the hub would have opened it with, to be used as it is. */
  | { kind: 'no_pr'; content?: PullRequestText };

export interface PullRequestText {
  title: string;
  body: string;
}

/** What the look came across, whatever it decided. */
export interface PushFound {
  files: StepFiles;
  /** Every untracked path behind `files.left`; null when there are too many to be kept. */
  untracked: string[] | null;
}

/** What the hub found when it looked whether a push step is done. */
export type PushVerdict = { found?: PushFound } & (
  /**
   * `prUrl`: the open PR of the work branch; null where the step needs none. `otherBase`: that PR was there already, and
   * goes into another branch than the run was shown to open one into.
   */
  | { type: 'verified'; prUrl: string | null; otherBase?: PrOtherBase }
  /** Pushed, but the repository is not registered: nothing says whether there is a PR. */
  | { type: 'pr_not_checked' }
  | { type: 'missing'; lacks: PushLack[] }
  /** Pushed, the hub has no key, and no PR could be seen without one. */
  | { type: 'keyless_no_pr'; content?: PullRequestText }
  | { type: 'no_changes' }
  /** `code` names why: words of the hub's, never what git or the provider said. */
  | { type: 'unverifiable'; code: string });

export type PushDecision =
  | { type: 'pass'; pushCheck: 'verified' | 'pr_not_checked'; prUrl: string | null; otherBase?: PrOtherBase }
  | { type: 'tell'; lacks: PushLack[] }
  | { type: 'ask'; reason: string };

/** `untracked` is not among them: it is only ever told, and a person is not asked about it as a lack. */
const LACK_REASON: Record<Exclude<PushLack['kind'], 'untracked'>, (lack: PushLack) => string> = {
  uncommitted: (lack) => `push_uncommitted: ${(lack as { files: number }).files}`,
  not_pushed: () => 'push_not_pushed',
  no_pr: () => 'push_no_pr',
};

/** What follows from a verdict. The agent is told once; `told` says it has been. No side effects. */
export function decidePush(verdict: PushVerdict, told: boolean): PushDecision {
  switch (verdict.type) {
    case 'verified':
      return { type: 'pass', pushCheck: 'verified', prUrl: verdict.prUrl, otherBase: verdict.otherBase };
    case 'pr_not_checked':
      return { type: 'pass', pushCheck: 'pr_not_checked', prUrl: null };
    case 'keyless_no_pr':
      return told ? { type: 'pass', pushCheck: 'pr_not_checked', prUrl: null }
        : { type: 'tell', lacks: [{ kind: 'no_pr', content: verdict.content }] };
    case 'missing':
      return told
        ? { type: 'ask', reason: verdict.lacks.flatMap((lack) => (lack.kind === 'untracked' ? [] : [LACK_REASON[lack.kind](lack)])).join('; ') }
        : { type: 'tell', lacks: verdict.lacks };
    case 'no_changes': {
      const left = verdict.found?.files.left?.total;
      return { type: 'ask', reason: left ? `push_only_new_files: ${left}` : 'push_no_changes' };
    }
    case 'unverifiable':
      return { type: 'ask', reason: `push_unverifiable: ${verdict.code}` };
  }
}
