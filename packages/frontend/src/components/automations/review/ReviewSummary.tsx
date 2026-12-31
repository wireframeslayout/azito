import { useTranslation } from 'react-i18next';
import type { AutomationPreviewView } from '@azito/contract';
import { Notice, VisibleText } from '../../ui';
import { whatText, whenText } from './summary';

/** When it runs, on what, with which workflow and permissions, and whether it acts outside: the whole in a few lines. */
export default function ReviewSummary({ view }: { view: AutomationPreviewView }) {
  const { t } = useTranslation('automations');
  const { automation, workflow, contents } = view;
  const profiles = contents?.profiles ?? [];
  const unasked = profiles.filter((profile) => profile.permissionMode === 'bypassPermissions');
  const pushes = contents?.steps.some((step) => step.verify === 'push');
  const authors = automation.target.kind === 'issues' ? automation.target.allowedAuthors : [];
  const items: [string, string][] = [
    [t('review.head.when'), whenText(t, automation)],
    [t('review.head.what'), whatText(t, view)],
    [t('review.head.workflow'), workflow?.label ?? automation.workflow],
    // Unknown, not none, where the contents could not be read.
    [t('review.head.permissions'), contents
      ? profiles.map((profile) => t('review.permission', { name: profile.name, mode: t(`review.mode.${profile.permissionMode}`) })).join(t('form.separator'))
      : t('review.unknown')],
    [t('review.head.outside'), contents ? t(pushes ? 'review.pushes' : 'review.noPush') : t('review.unknown')],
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
      {authors.length > 0 && unasked.length > 0 && (
        <Notice tone="warning">
          <VisibleText text={t('review.unaskedAuthors', { authors: authors.map((author) => author.login).join(', ') })} />
        </Notice>
      )}
    </>
  );
}
