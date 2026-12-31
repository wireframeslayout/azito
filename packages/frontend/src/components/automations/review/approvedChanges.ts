import type { TFunction } from 'i18next';
import type { AutomationPreviewView } from '@azito/contract';
import { whenText } from './summary';

/** What is compared: of what was last turned on, or of what would be now. */
export type Shown = Pick<AutomationPreviewView, 'workflow' | 'steps' | 'target' | 'issueRepository' | 'contents'>;

export type ChangeKind =
  'workflow' | 'step' | 'skill' | 'module' | 'profile' | 'instructions' | 'secrets' | 'server' | 'repository' | 'issueRepository' | 'place' | 'review'
  | SettingKind | 'includeExisting';

type SettingKind =
  'name' | 'workflowChoice' | 'defaultProfile' | 'serverChoice' | 'baseBranch' | 'request' | 'when' | 'targetKind' | 'repositoryChoice' | 'labels'
  | 'authors' | 'parallel' | 'issueCounts';

export interface Change {
  id: string;
  kind: ChangeKind;
  /** The step, skill, module or profile it is of. */
  name?: string;
  /** Empty: there was none. */
  before: string;
  after: string;
}

/** One `key: value` line each, in one order, so that the same value reads the same. */
function lines(value: unknown, prefix = ''): string[] {
  if (value === null || value === undefined) return [];
  if (typeof value !== 'object') return [`${prefix}: ${String(value)}`];
  return Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([key, item]) => lines(item, prefix === '' ? key : `${prefix}.${key}`));
}

const written = (value: unknown): string => lines(value).join('\n');

const byName = <T extends { name: string }>(items: readonly T[]): Map<string, T> => new Map(items.map((item) => [item.name, item]));

/** The text of a skill with its files, which are told by their digest: their content is not part of what is shown. */
function skillText(skill: NonNullable<Shown['contents']>['skills'][number]): string {
  const files = skill.files.map((file) => `${file.path} (${file.bytes} B, ${file.executable ? 'x, ' : ''}sha256 ${file.sha256})`);
  return [`layer: ${skill.layer}`, ...files, '', skill.body].join('\n');
}

function named<T extends { name: string }>(kind: ChangeKind, before: readonly T[], after: readonly T[], text: (item: T) => string): Change[] {
  const was = byName(before);
  const is = byName(after);
  return [...new Set([...was.keys(), ...is.keys()])].map((name) => ({
    id: `${kind}:${name}`, kind, name,
    before: was.has(name) ? text(was.get(name)!) : '',
    after: is.has(name) ? text(is.get(name)!) : '',
  }));
}

const stepsOf = (shown: Shown) => (shown.contents?.steps ?? []).map((step) => ({ ...step, name: String(step.id) }));

/** Everything that differs between what was last turned on and what would be now, item by item. */
export function changesBetween(before: Shown, after: Shown): Change[] {
  const was = before.contents;
  const is = after.contents;
  const one = (kind: ChangeKind, a: unknown, b: unknown): Change => ({ id: kind, kind, before: written(a), after: written(b) });
  const found: Change[] = [
    one('workflow', before.workflow, after.workflow),
    ...named('step', stepsOf(before), stepsOf(after), ({ name: _name, ...step }) => written(step)),
    ...named('skill', was?.skills ?? [], is?.skills ?? [], skillText),
    ...named('module', was?.modules ?? [], is?.modules ?? [], (module) => module.body),
    ...named('profile', was?.profiles ?? [], is?.profiles ?? [], ({ name: _name, ...profile }) => written(profile)),
    { id: 'instructions', kind: 'instructions', before: was?.projectInstructions ?? '', after: is?.projectInstructions ?? '' },
    { id: 'secrets', kind: 'secrets', before: [...was?.secretNames ?? []].sort().join('\n'), after: [...is?.secretNames ?? []].sort().join('\n') },
    one('server', was?.server, is?.server),
    one('repository', was?.repository, is?.repository),
    one('issueRepository', before.issueRepository, after.issueRepository),
    one('place', before.target, after.target),
    one('review', { selfReviewMaxAttempts: was?.selfReviewMaxAttempts }, { selfReviewMaxAttempts: is?.selfReviewMaxAttempts }),
  ];
  return found.filter((change) => change.before !== change.after);
}

/** The settings themselves and the count of what they would take: saved anew on another screen, or moved on meanwhile. */
function settingsOf(t: TFunction<'automations'>, view: AutomationPreviewView): Record<SettingKind, string> {
  const { automation, issues } = view;
  const { target } = automation;
  const overIssues = target.kind === 'issues' ? target : null;
  return {
    name: automation.name,
    workflowChoice: automation.workflow,
    defaultProfile: automation.defaultProfile,
    serverChoice: automation.serverName ?? '',
    baseBranch: automation.baseBranch ?? '',
    request: target.kind === 'fixed' ? target.request : '',
    when: whenText(t, automation),
    targetKind: t(`form.target.${target.kind}`),
    repositoryChoice: overIssues ? String(overIssues.repositoryId) : '',
    labels: overIssues ? [...overIssues.labels].sort().join('\n') : '',
    authors: overIssues ? overIssues.allowedAuthors.map((author) => `${author.login} (#${author.userId})`).sort().join('\n') : '',
    parallel: String(automation.maxParallel),
    issueCounts: issues
      ? [
        t('review.issues.title', { matching: issues.matching, unhandled: issues.unhandled }),
        t('review.issues.unattended', { count: issues.unattended.count }),
        ...issues.unattended.authors.map((author) => t('review.issues.author', { login: author.login, count: author.count })),
      ].join('\n')
      : '',
  };
}

export function settingsBetween(t: TFunction<'automations'>, before: AutomationPreviewView, after: AutomationPreviewView): Change[] {
  const was = settingsOf(t, before);
  const is = settingsOf(t, after);
  return (Object.keys(was) as SettingKind[])
    .filter((kind) => was[kind] !== is[kind])
    .map((kind) => ({ id: kind, kind, before: was[kind], after: is[kind] }));
}
