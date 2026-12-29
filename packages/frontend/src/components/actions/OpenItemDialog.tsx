import { useTranslation } from 'react-i18next';
import { useIsMobile } from '../../hooks/useIsMobile';
import { ResponsiveDialog, VisibleText } from '../ui';

/** All that a row cuts short, as it was when it was opened. */
export interface RowText {
  title: string;
  choices: string[];
  /** Why it came back with what was chosen, and what failed. */
  messages: string[];
  /** It cannot be answered from its row, and its detail has no screen yet. */
  elsewhere: boolean;
  /** No screen of this version can answer it: not to be sent to one. */
  noScreen: boolean;
}

export default function OpenItemDialog({ text, onClose }: { text: RowText; onClose: () => void }) {
  const { t } = useTranslation('workspace');
  const mobile = useIsMobile();
  return (
    <ResponsiveDialog mobile={mobile} title={t('actions.title')} onClose={onClose} maxWidth={480}>
      <div className="action-dialog">
        <p className="action-dialog-title"><VisibleText text={text.title} /></p>
        {text.messages.map((message) => <p key={message}><VisibleText text={message} /></p>)}
        {text.choices.length > 0 && (
          <ul aria-label={t('actions.choices')}>
            {text.choices.map((choice, index) => <li key={index}><VisibleText text={choice} /></li>)}
          </ul>
        )}
        {text.elsewhere && <p className="action-dialog-note">{t(text.noScreen ? 'actions.noAnswerScreen' : 'actions.answerElsewhere')}</p>}
      </div>
    </ResponsiveDialog>
  );
}
