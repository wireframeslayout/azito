import { useTranslation } from 'react-i18next';
import { Button, FormSelect, MenuButton } from '../ui';
import { Icon } from '../ui/Icon';
import { StyleSwitcher } from '../transcript/StyleSwitcher';
import { useTranscriptStyle } from '../transcript/transcriptStyle';
import type { SessionDetail } from './sessionTypes';

interface SessionHeaderProps {
  detail: SessionDetail;
  /** The conversation whose text is shown: the current one, or an earlier one (`/clear` starts a new one). */
  shown: string;
  onShow: (harnessSessionId: string) => void;
  onSettings: () => void;
  onArchive: () => void;
}

export default function SessionHeader({ detail, shown, onShow, onSettings, onArchive }: SessionHeaderProps) {
  const { t } = useTranslation('chat');
  const [style, setStyle] = useTranscriptStyle();
  const { session, conversations } = detail;
  return (
    <header className="chat-header">
      <h2 className="chat-title">{session.title ?? t('untitled', { id: session.id })}</h2>
      {conversations.length > 0 && (
        <FormSelect className="chat-conversations" aria-label={t('conversations.label')} value={shown} onChange={(e) => onShow(e.target.value)}>
          <option value={session.harnessSessionId}>{t('conversations.current')}</option>
          {conversations.map((conversation, index) => (
            <option key={conversation.harnessSessionId} value={conversation.harnessSessionId}>{t('conversations.earlier', { number: index + 1 })}</option>
          ))}
        </FormSelect>
      )}
      {!session.archivedAt && (
        <>
          <Button size="sm" disabled title={t('openInCliSoon')}>{t('openInCli')}</Button>
          <StyleSwitcher value={style} onChange={setStyle} compact />
          <MenuButton
            label={t('menu')}
            className="icon-btn toolbar-btn"
            items={[
              { label: t('settings'), onClick: onSettings },
              { label: t('archive'), onClick: onArchive, disabled: session.activity !== 'idle' },
            ]}
          >
            <Icon name="more" size={16} />
          </MenuButton>
        </>
      )}
    </header>
  );
}
