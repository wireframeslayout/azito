import { useTranslation } from 'react-i18next';
import MarkdownRenderer from '../../MarkdownRenderer';
import { Icon } from '../../ui/Icon';
import type { TranscriptEntry } from '../transcriptTypes';

const textOf = (entry: TranscriptEntry): string => entry.blocks.map((block) => (block.kind === 'text' ? block.text : '')).join('\n');

/**
 * 人が書いていないのに user として記録される文（isInserted）。全表示スタイル共通。連絡は、エージェントが何に応じたかが
 * 分かるように開いて見せる。要約と自動で入った文は長く、読むことが少ないので畳んでおく。
 */
export function InsertedRow({ entry }: { entry: TranscriptEntry }) {
  const { t } = useTranslation('transcript');
  const isPeer = entry.systemKind === 'peer_message';
  const label = isPeer
    ? entry.peerName ? t('conversation.peerMessageFrom', { name: entry.peerName }) : t('conversation.peerMessage')
    : entry.systemKind === 'compact_summary' ? t('conversation.compactSummary') : t('conversation.insertedText');
  return (
    <details className="tool-run inserted-row" open={isPeer}>
      <summary>
        <Icon name={isPeer ? 'transcript' : 'info'} size={16} />
        <span>{label}</span>
        <span className="tool-run-chevron"><Icon name="chevron-right" size={16} /></span>
      </summary>
      <div className="inserted-row-body"><MarkdownRenderer content={textOf(entry)} /></div>
    </details>
  );
}
