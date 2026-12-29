import { useTranslation } from 'react-i18next';
import type { ReactNode } from 'react';
import { Icon } from '../ui/Icon';
import type { ContextBlock } from './groupToolBlocks';
import { summarizeToolRun, toolRunKinds } from './toolRunSummary';

export function ToolRunGroup({ blocks, children }: { blocks: ContextBlock[]; children: ReactNode }) {
  const { t } = useTranslation('transcript');
  const summary = summarizeToolRun(blocks);
  const kinds = toolRunKinds(summary.counts);
  const parts = kinds.map(({ kind, count }) => `${t(`conversation.toolKinds.${kind}`)} ${count}`).join(t('conversation.toolRunSeparator'));
  const title = parts
    ? `${t('conversation.toolRun', { count: summary.total })}${t('conversation.toolRunGap')}${parts}`
    : t('conversation.toolRun', { count: summary.total });
  return <details className="tool-run"><summary><Icon name="terminal" size={16} /><span>{title}</span>{summary.errors > 0 && <span className="tool-run-errors">{t('conversation.toolRunErrors', { count: summary.errors })}</span>}<span className="tool-run-chevron"><Icon name="chevron-right" size={16} /></span></summary>{children}</details>;
}
