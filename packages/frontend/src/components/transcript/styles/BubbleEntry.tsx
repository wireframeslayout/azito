import { useTranslation } from 'react-i18next';
import { computeThinkingGapSeconds, formatEntryTimestamp, taskNotificationSummary } from '../transcriptFormat';
import type { TranscriptEntry } from '../transcriptTypes';
import { CommandRow } from './CommandRow';
import { InteractionCard } from './InteractionCard';
import { InterruptedRow } from './InterruptedRow';
import { SystemEntryText } from './SystemEntryText';
import { SystemOtherChip } from './SystemOtherChip';
import { BlockList } from './BlockList';
import { buildBlockSegments, type BlockSegment } from '../groupToolBlocks';
import { ToolRunGroup } from '../ToolRunGroup';
import MediaBlocks from '../MediaBlocks';
import type { StyleGroupProps } from './types';

/** グループ内の各エントリを縦に連結して描画する（B1: ロールグルーピング）。gap は小さめ。 */
function GroupEntries({ entries, prevTimestamp, isUser, mediaMatches }: {
  entries: TranscriptEntry[];
  prevTimestamp: string | null;
  isUser: boolean;
  mediaMatches?: ReadonlyMap<string, string>;
}) {
  const markedEntries = new Set<string>();
  const imagePosition = (entryKey: string, block: TranscriptEntry['blocks'][number]) => {
    const entry = entries.find((candidate) => candidate.uuid === entryKey);
    if (!entry) throw new Error(`Media entry ${entryKey} is not in this transcript group`);
    const blockIndex = entry.blocks.indexOf(block);
    if (blockIndex < 0) throw new Error(`Media block is not in transcript entry ${entryKey}`);
    const imageIndex = entry.blocks.slice(0, blockIndex)
      .filter((candidate) => candidate.kind === 'media' && candidate.mediaType.startsWith('image/') && candidate.state !== 'unsupported').length;
    return imageIndex;
  };
  const imageKey = (entryKey: string, block: TranscriptEntry['blocks'][number]) => `${entryKey}:${imagePosition(entryKey, block)}`;
  const pendingForEntry = new Map([...(mediaMatches ?? [])].map(([pendingId, uuid]) => [uuid, pendingId]));
  const renderSegment = (segment: BlockSegment) => {
    if (segment.isMedia) {
      const blocks = segment.blocks.flatMap(({ block }) => (block.kind === 'media' ? [block] : []));
      const imageKeys = segment.blocks.flatMap(({ entryKey, block }) =>
        block.kind === 'media' && block.mediaType.startsWith('image/') && block.state !== 'unsupported' ? [imageKey(entryKey, block)] : []);
      const imageAliases = segment.blocks.flatMap(({ entryKey, block }) => {
        if (block.kind !== 'media' || !block.mediaType.startsWith('image/') || block.state === 'unsupported') return [];
        const pendingId = pendingForEntry.get(entryKey);
        return [pendingId === undefined ? undefined : `${pendingId}:${imagePosition(entryKey, block)}`];
      });
      return <MediaBlocks blocks={blocks} imageKeys={imageKeys} imageAliases={imageAliases} role="recorded" />;
    }
    const content = segment.blocks.map((item) => <BlockList key={item.key} blocks={[item.block]} markdownText={item.markdownText} thinkingSeconds={item.thinkingSeconds} references={isUser} />);
    if (segment.isToolRun) return <ToolRunGroup blocks={segment.blocks}>{content}</ToolRunGroup>;
    if (segment.entryType !== 'tool') return <div className={isUser ? 'thread-bubble' : 'thread-answer'}>{content}</div>;
    return content;
  };
  return <>{buildBlockSegments(entries, prevTimestamp).map((segment, i) => {
    const entryKey = segment.blocks[0]?.entryKey;
    const anchorKey = entryKey && !markedEntries.has(entryKey) ? entryKey : undefined;
    if (anchorKey) markedEntries.add(anchorKey);
    return (
      <div key={segment.key} className="thread-segment" data-transcript-entry={anchorKey} style={{ marginTop: i > 0 ? 'var(--space-1)' : 0, minWidth: 0, maxWidth: '100%' }}>
        {renderSegment(segment)}
      </div>
    );
  })}</>;
}

/**
 * 会話の 1 まとまり（ロールグルーピング B1）。user は右寄せのバブル、assistant は左寄せの枠なしの本文。
 * 境界線は使わず、位置と面だけで発話者を区別する。見出しは置かず、発言者は読み上げ用の文で伝え、
 * 時刻とモデル名はまとまりの終わりに 1 回だけ描画する。
 */
export default function BubbleEntry({ group, prevTimestamp, agentLabel, mediaMatches }: StyleGroupProps) {
  const { t, i18n } = useTranslation('transcript');
  const lastEntry = group.entries[group.entries.length - 1];
  const timeLabel = formatEntryTimestamp(lastEntry.timestamp, i18n.language);
  const groupModel = group.type === 'user' ? undefined : [...group.entries].reverse().find((entry) => entry.model)?.model;
  const meta = [timeLabel, groupModel].filter(Boolean).join(' · ');

  if (group.type === 'tool') {
    return (
      <div className="thread-group">
        <span className="sr-only">{agentLabel}</span>
        <GroupEntries entries={group.entries} prevTimestamp={prevTimestamp} isUser={false} mediaMatches={mediaMatches} />
        {meta && <div className="thread-meta">{meta}</div>}
      </div>
    );
  }

  if (group.type === 'interrupted') {
    return (
      <>
        {group.entries.map((entry) => <div key={entry.uuid} data-transcript-entry={entry.uuid}><InterruptedRow /></div>)}
      </>
    );
  }

  if (group.type === 'command') {
    return (
      <>
        {group.entries.map((entry) => <div key={entry.uuid} data-transcript-entry={entry.uuid}><CommandRow entry={entry} /></div>)}
      </>
    );
  }

  if (group.type === 'interaction') {
    return (
      <>
        {group.entries.map((entry) => <div key={entry.uuid} data-transcript-entry={entry.uuid}><InteractionCard entry={entry} /></div>)}
      </>
    );
  }

  if (group.type === 'system' || group.type === 'other') {
    let prevTs = prevTimestamp;
    return (
      <SystemOtherChip entryType={group.type}>
        {group.entries.map((entry) => {
          const thinkingSeconds = computeThinkingGapSeconds(prevTs, entry.timestamp);
          prevTs = entry.timestamp;
          const notification = taskNotificationSummary(entry);
          if (notification !== null) return <div key={entry.uuid} data-transcript-entry={entry.uuid}><SystemEntryText entry={entry} /></div>;
          return <div key={entry.uuid} data-transcript-entry={entry.uuid}><BlockList blocks={entry.blocks} markdownText={false} thinkingSeconds={thinkingSeconds} /></div>;
        })}
      </SystemOtherChip>
    );
  }

  const isUser = group.type === 'user';
  return (
    <div className={isUser ? 'thread-group is-user' : 'thread-group'}>
      {/* Who said it is told by the layout to the eye, and in words to a screen reader. */}
      <span className="sr-only">{isUser ? t('speaker.you') : agentLabel}</span>
      <GroupEntries entries={group.entries} prevTimestamp={prevTimestamp} isUser={isUser} mediaMatches={mediaMatches} />
      {meta && <div className="thread-meta">{meta}</div>}
    </div>
  );
}
