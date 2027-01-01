import { useTranslation } from 'react-i18next';
import type { AutomationPreviewView } from '@azito/contract';
import { Notice, VisibleText } from '../../ui';
import RequestHead from './RequestHead';
import { whatText, whenText } from './summary';

/** When it runs, on what, with which workflow and permissions, and whether it acts outside: the whole in a few lines. */
export default function ReviewSummary({ view, once = false }: {
  view: AutomationPreviewView;
  /** Of one run a person starts: no schedule, and nobody's approval is left out. */
  once?: boolean;
}) {
  const { t } = useTranslation('automations');
  const { automation, workflow, contents } = view;
  const profiles = contents?.profiles ?? [];
  const unasked = profiles.filter((profile) => profile.permissionMode === 'bypassPermissions');
  const pushes = contents?.steps.some((step) => step.verify === 'push');
  const authors = !once && automation.target.kind === 'issues' ? automation.target.allowedAuthors : [];
  // Where a run waits for a person: known before it is left to run by itself.
  const asking = view.steps.filter((step) => step.confirm).map((step) => step.label);
  const authorNames = authors.map((author) => author.login).join(t('form.separator'));
  const items: [string, string][] = [
    [t('review.head.when'), once ? t('trial.when') : whenText(t, automation)],
    [t('review.head.what'), whatText(t, view)],
    [t('review.head.workflow'), workflow?.label ?? automation.workflow],
    // Unknown, not none, where the contents could not be read.
    [t('review.head.permissions'), contents
      ? profiles.map((profile) => t('review.permission', { name: profile.name, mode: t(`review.mode.${profile.permissionMode}`) })).join(t('form.separator'))
      : t('review.unknown')],
    [t('review.head.outside'), contents ? t(pushes ? 'review.pushes' : 'review.noPush') : t('review.unknown')],
    ...(authors.length > 0 ? [[t('review.head.unapproved'), authorNames] as [string, string]] : []),
    ...(asking.length > 0 ? [[t('review.head.asks'), t('review.asks', { steps: asking.join(t('form.separator')) })] as [string, string]] : []),
  ];
  return (
    <>
      <dl className="automation-summary">
        {items.map(([term, value]) => (
          <div key={term}>
            <dt>{term}</dt>
            <dd><VisibleText text={value} /></dd>
          </div>
        ))}
      </dl>
      {automation.target.kind === 'fixed' && (
        <section>
          <h3 className="automation-subtitle">{t('form.request')}</h3>
          <RequestHead request={automation.target.request} />
        </section>
      )}
      {authors.length > 0 && unasked.length > 0 && (
        <Notice tone="warning">
          <VisibleText text={t('review.unaskedAuthors', { authors: authorNames })} />
        </Notice>
      )}
    </>
  );
}
