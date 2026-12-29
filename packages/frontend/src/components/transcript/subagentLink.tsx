import { createContext, useContext } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../ui';

/** How to open the subagent a `tool_use` started; null where that call started none that is listed. */
export const SubagentLinkContext = createContext<(toolUseId: string) => (() => void) | null>(() => null);

export function SubagentOpenButton({ toolUseId }: { toolUseId: string }) {
  const { t } = useTranslation('transcript');
  const open = useContext(SubagentLinkContext)(toolUseId);
  if (!open) return null;
  return <Button size="sm" className="subagent-open" onClick={open}>{t('subagents.openFromCall')}</Button>;
}
