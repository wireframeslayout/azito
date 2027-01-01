import { useTranslation } from 'react-i18next';
import type { AutomationPreviewView } from '@azito/contract';
import PrTarget from '../../threads/workflow/PrTarget';
import StepPreviewList from '../../threads/workflow/StepPreviewList';
import { VisibleText } from '../../ui';
import { repositoryLabel } from './repositoryLabel';
import TextFold from './TextFold';
import '../../threads/workflow/workflow.css';

/** Everything a run is made of, closed until asked for. */
export default function ReviewDetails({ view }: { view: AutomationPreviewView }) {
  const { t } = useTranslation('automations');
  const { automation, contents, target } = view;
  const place: [string, string | null | undefined][] = [
    [t('form.server'), target.serverName],
    [t('review.folder'), target.workingDirectory],
    [t('form.baseBranch'), target.baseBranch],
    [t('review.repository'), target.repository && repositoryLabel(target.repository)],
    [t('review.parallel'), String(automation.maxParallel)],
  ];
  return (
    <div className="automation-details">
      {!target.skipPr && <PrTarget target={target} />}
      <details className="automation-fold">
        <summary>{t('review.steps', { count: view.steps.length })}</summary>
        <div className="automation-fold-body"><StepPreviewList steps={view.steps} problems={view.problems} modeName={(mode) => t(`review.mode.${mode}`)} /></div>
      </details>
      <details className="automation-fold">
        <summary>{t('review.place')}</summary>
        <dl className="automation-summary automation-fold-body">
          {place.map(([term, value]) => value != null && (
            <div key={term}>
              <dt>{term}</dt>
              <dd><VisibleText text={value} /></dd>
            </div>
          ))}
        </dl>
      </details>
      {contents && (
        <>
          <details className="automation-fold">
            <summary>{t('review.profiles')}</summary>
            <ul className="automation-list automation-fold-body">
              {contents.profiles.map((profile) => (
                <li key={profile.name}>
                  <VisibleText text={[profile.name, profile.harness, profile.model, profile.effort, t(`review.mode.${profile.permissionMode}`)].filter(Boolean).join(' · ')} />
                  {profile.extraArgsCount > 0 && <span className="automation-meta"> {t('review.extraArgs', { count: profile.extraArgsCount })}</span>}
                </li>
              ))}
            </ul>
          </details>
          {contents.skills.map((skill) => (
            <TextFold key={skill.name} title={t('review.skill', { name: skill.name })}
              note={skill.files.length > 0 && <span className="automation-meta"> {t('review.files', { count: skill.files.length, names: skill.files.map((file) => file.path).join(', ') })}</span>}
              text={skill.body} />
          ))}
          {contents.modules.map((module, index) => (
            <TextFold key={module.name} title={t('review.module', { name: module.name })} text={module.body}
              // Said where the word first stands.
              note={index === 0 && <span className="automation-meta"> {t('review.moduleIs')}</span>} />
          ))}
          {contents.projectInstructions !== null && contents.projectInstructions !== '' && (
            <TextFold title={t('review.instructions')} text={contents.projectInstructions} />
          )}
          <p className="automation-meta">
            <VisibleText text={contents.secretNames.length > 0 ? t('review.secrets', { names: contents.secretNames.join(', ') }) : t('review.noSecrets')} />
          </p>
        </>
      )}
    </div>
  );
}
