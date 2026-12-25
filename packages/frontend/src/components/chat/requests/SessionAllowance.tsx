import { useTranslation } from 'react-i18next';
import { VisibleText } from '../../ui';
import type { SessionRequest } from '../sessionTypes';

type Item = NonNullable<SessionRequest['sessionAllowance']>[number];

/** What "allow for this chat" would allow, one line per thing, in words: said before it is chosen. */
export default function SessionAllowance({ id, items }: { id: string; items: Item[] }) {
  const { t } = useTranslation('chat');
  const line = (item: Item): string => {
    if (item.type === 'accept_edits') return t('request.allowance.edits');
    if (item.type === 'directory') return t('request.allowance.directory', { path: item.path });
    if (item.content === null) return t('request.allowance.tool', { tool: item.tool });
    // `npm test:*` and `npm test *` allow whatever starts with it.
    const prefix = /^(.+?)(?::\*| \*)$/.exec(item.content)?.[1];
    if (prefix) return t('request.allowance.prefix', { tool: item.tool, prefix });
    return t('request.allowance.rule', { tool: item.tool, content: item.content });
  };
  return (
    <ul id={id} className="chat-request-allowance">
      {items.map((item, index) => <li key={index}>{t('request.allowance.label')} <VisibleText text={line(item)} oneLine /></li>)}
    </ul>
  );
}
