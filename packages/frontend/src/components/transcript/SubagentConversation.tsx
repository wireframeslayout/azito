import { useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import ChatSurface from './ChatSurface';
import { hostUnavailableReason } from './hostUnavailable';
import type { TranscriptLogHandle } from './TranscriptLog';
import { useTranscriptFeed, type TranscriptSource } from './useTranscriptFeed';

const noop = () => {};

interface SubagentConversationProps {
  source: TranscriptSource;
  conversationKey: string;
  header: ReactNode;
  /** The chat's input, read-only. */
  composer: ReactNode;
  isVisible?: boolean;
}

/** A subagent's conversation, which can only be read. Where it is read from is the caller's. */
export default function SubagentConversation({ source, conversationKey, header, composer, isVisible = true }: SubagentConversationProps) {
  const { t } = useTranslation('transcript');
  const logRef = useRef<TranscriptLogHandle>(null);
  const feed = useTranscriptFeed(source, logRef, noop, !isVisible);
  const hostUnavailable = hostUnavailableReason(feed.error ?? undefined);
  return (
    <ChatSurface
      conversationKey={conversationKey}
      isVisible={isVisible}
      header={header}
      log={{
        ref: logRef,
        entries: feed.entries,
        loading: feed.loading,
        notFound: feed.notFound,
        error: feed.error,
        errorDescription: hostUnavailable ? `${t(`windowChat.notFound.${hostUnavailable}`)} ${t(`windowChat.hostUnavailableDescription.${hostUnavailable}`)}` : null,
        onRetry: feed.retry,
        older: feed.older,
        agentLabel: 'CLAUDE',
      }}
      composer={composer}
    />
  );
}
