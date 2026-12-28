import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import MarkdownRenderer from '../../MarkdownRenderer';
import { CollapsibleBlock } from '../CollapsibleBlock';
import { ReferenceText } from '../ReferenceText';
import { SubagentOpenButton } from '../subagentLink';
import type { TranscriptBlock } from '../transcriptTypes';
import { ThinkingChip } from './ThinkingChip';
import MediaBlocks from '../MediaBlocks';

function TextBlock({ text, markdown, references }: { text: string; markdown: boolean; references: boolean }) {
  if (markdown) {
    return <MarkdownRenderer content={text} />;
  }
  return (
    <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 'var(--font-base)', lineHeight: 1.8, fontFamily: 'var(--font-prose)' }}>
      {references ? <ReferenceText text={text} /> : text}
    </div>
  );
}

export function BlockList({ blocks, markdownText, thinkingSeconds, references = false }: {
  blocks: TranscriptBlock[];
  markdownText: boolean;
  thinkingSeconds: number | null;
  /** A person's message: its `@W-41` are drawn as what they name. */
  references?: boolean;
}) {
  const { t } = useTranslation('transcript');

  return (
    <>
      {blocks.map((block, i) => {
        switch (block.kind) {
          case 'text':
            return <TextBlock key={i} text={block.text} markdown={markdownText} references={references} />;
          case 'thinking':
            return <ThinkingChip key={i} text={block.text} seconds={thinkingSeconds} />;
          case 'tool_use':
            return (
              <Fragment key={i}>
                <CollapsibleBlock
                  icon="terminal"
                  label={t('conversation.toolChip', { name: block.name })}
                  expandedLabel={t('conversation.toolUse', { name: block.name })}
                  truncatedNote={block.truncated ? t('conversation.blockTruncated') : undefined}
                >
                  {block.input}
                </CollapsibleBlock>
                {block.toolUseId !== undefined && <SubagentOpenButton toolUseId={block.toolUseId} />}
              </Fragment>
            );
          case 'tool_result':
            return (
              <CollapsibleBlock
                key={i}
                icon="file"
                tone={block.isError ? 'danger' : 'default'}
                status={block.isError ? 'error' : 'success'}
                label={block.isError ? t('conversation.toolResultChipError') : t('conversation.toolResultChip')}
                expandedLabel={block.isError ? t('conversation.toolResultError') : t('conversation.toolResult')}
                truncatedNote={block.truncated ? t('conversation.blockTruncated') : undefined}
              >
                {block.text}
              </CollapsibleBlock>
            );
          case 'media':
            return <MediaBlocks key={i} blocks={[block]} />;
          default:
            return null;
        }
      })}
    </>
  );
}
