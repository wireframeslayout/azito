import { useTranslation } from 'react-i18next';
import { useToast } from '../../hooks/useToast';
import { paths } from '../../paths';
import { useOpenThread } from '../frame/next/useOpenThread';
import { copyText } from '../storage/storageFiles';
import { Badge, MenuButton } from '../ui';
import { Icon } from '../ui/Icon';
import type { ThreadDetail } from './threadTypes';

export default function ThreadHeader({ thread }: { thread: ThreadDetail }) {
  const { t } = useTranslation('workspace');
  const { showToast } = useToast();
  const openThread = useOpenThread();
  const { parent } = thread;

  const copyLink = () => {
    void copyText(`${window.location.origin}${paths.root()}?thread=${thread.id}`).then(
      () => showToast(t('thread.linkCopied')),
      (err: unknown) => showToast(t('thread.copyFailed', { reason: err instanceof Error ? err.message : String(err) }), { error: true }),
    );
  };

  return (
    <header className="thread-header">
      <h2 className="thread-title" title={thread.title}>
        <span className="thread-number">#{thread.id}</span>
        <span className="thread-name">{thread.title}</span>
      </h2>
      {thread.archivedAt !== null && <Badge>{t('thread.archived')}</Badge>}
      <MenuButton
        label={t('thread.menu')}
        className="icon-btn toolbar-btn thread-menu"
        items={[
          { label: t('thread.copyLink'), onClick: copyLink },
          ...(parent ? [{ label: t('thread.openParent'), onClick: () => openThread({ threadId: parent.id, title: parent.title }) }] : []),
        ]}
      >
        <Icon name="more" size={16} />
      </MenuButton>
    </header>
  );
}
