import type { ProjectLeftBehindView } from '@azito/contract';
import { useTranslation } from 'react-i18next';
import KeptWorktreeText from '../workspace/KeptWorktreeText';
import { CopyableCommand, VisibleText } from '../ui';
import './projectDeletion.css';

/** What a deleted project has left on its servers. */
export default function DeletionLeftBehind({ leftBehind }: { leftBehind: ProjectLeftBehindView }) {
  const { t } = useTranslation('projects');
  const { worktrees, unitPlaces, conversations } = leftBehind;
  return (
    <div className="project-deletion" role="status">
      {worktrees.length > 0 && (
        <section>
          <h3>{t('settings.danger.leftBehind.worktrees')}</h3>
          <ul>{worktrees.map((worktree) => <li key={`${worktree.threadId}:${worktree.path}`}><KeptWorktreeText worktree={worktree} /></li>)}</ul>
        </section>
      )}
      {unitPlaces.length > 0 && (
        <section>
          <h3>{t('settings.danger.leftBehind.unitPlaces')}</h3>
          <ul>
            {unitPlaces.map((place) => (
              <li key={`${place.threadId}:${place.kind}:${place.serverName}:${place.place}`}>
                <p>
                  <VisibleText text={t(`settings.danger.leftBehind.${place.kind}`, { server: place.serverName })} />
                  {!place.checked && <> {t('settings.danger.leftBehind.unchecked')}</>}
                </p>
                <CopyableCommand command={place.place} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {conversations.length > 0 && (
        <section>
          <h3>{t('settings.danger.leftBehind.conversations')}</h3>
          <ul>
            {conversations.map((conversation) => (
              <li key={conversation.sessionId}>
                <p><VisibleText text={t('settings.danger.leftBehind.conversation', { number: conversation.number, server: conversation.serverName })} /></p>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
