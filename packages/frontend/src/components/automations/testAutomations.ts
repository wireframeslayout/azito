// What the automation screen's tests are given.
import type { AutomationFireView, AutomationPreviewView, AutomationView } from '@azito/contract';

export const automation = (more: Partial<AutomationView> = {}): AutomationView => ({
  id: 3, threadId: 7, projectId: 1, name: 'Nightly', workflow: 'fix', defaultProfile: 'std', serverName: null, baseBranch: null,
  trigger: { kind: 'schedule', days: 'daily', times: ['09:00'], timeZone: 'Asia/Tokyo' }, target: { kind: 'fixed', request: 'Look for stale files' },
  maxParallel: 1, enabled: false, pausedReason: null, rev: 1, nextRunAt: '2027-01-02T00:00:00.000Z', createdAt: '2027-01-01', updatedAt: '2027-01-01', ...more,
});

export const contents = (body = 'Look twice'): NonNullable<AutomationPreviewView['contents']> => ({
  workflow: { name: 'fix', label: 'Fix', layer: 'global' },
  steps: [{ id: 'plan', label: 'Plan', verify: 'push' }],
  skills: [{ name: 'plan-skill', layer: 'user', body, files: [] }],
  modules: [],
  profiles: [{ name: 'std', harness: 'claude', model: null, effort: null, permissionMode: 'bypassPermissions', extraArgsCount: 0 }],
  projectInstructions: null,
  secretNames: ['API_KEY'],
  server: { name: 'local', workingDirectory: '/p', branch: null, type: 'local', host: null, agentPort: null, sshHost: null, isolationIntent: false, distributeCode: false, distributionRepositoryId: null },
  selfReviewMaxAttempts: null,
  repository: null,
});

export const previewOf = (more: Partial<AutomationPreviewView> = {}): AutomationPreviewView => ({
  automation: automation(),
  fingerprint: 'a'.repeat(64),
  workflow: { name: 'fix', label: 'Fix', layer: 'global' },
  steps: [{ id: 'plan', label: 'Plan', kind: 'agent', after: [], skill: 'plan-skill', profiles: [{ name: 'std', harness: 'claude', model: null, effort: null, permissionMode: 'bypassPermissions' }], writes: true, confirm: false, conversation: 'new' }],
  target: { serverName: 'local', workingDirectory: '/p', baseBranch: 'main', targetBranch: null, workBranch: null, taskSkipPr: false, skipPr: false, continues: null, repository: null },
  issueRepository: null,
  contents: contents(),
  approved: null,
  problems: [],
  ...more,
});

export const aFire = (id: number, more: Partial<AutomationFireView> = {}): AutomationFireView => ({
  id, number: id, kind: 'due', trigger: 'schedule', state: 'ended', outcome: 'completed', reason: null, reasonDetail: null,
  childThreadId: 100 + id, childThread: 'open', runId: 200 + id, cancelRequested: false, createdAt: '2027-01-01 00:00:00', endedAt: null,
  issue: null, unattendedAuthor: null, rerunOf: null, worktree: null, ...more,
});
