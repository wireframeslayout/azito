// The inputs of a chat with an owner of their text around them, for tests of the input itself.
import type { ComponentProps } from 'react';
import ChatComposer, { type ChatComposerProps } from '../ChatComposer';
import ConversationView from '../ConversationView';
import PromptInputBar from '../PromptInputBar';
import SubagentChat from '../SubagentChat';
import { useComposerDraft } from '../useComposerDraft';

export type HostedComposerProps = Omit<ChatComposerProps, 'draft'> & { draftKey: string };

export function HostedComposer({ draftKey, ...props }: HostedComposerProps) {
  return <ChatComposer {...props} draft={useComposerDraft(draftKey)} />;
}

export type HostedPromptInputBarProps = Omit<ComponentProps<typeof PromptInputBar>, 'draft'> & { draftKey: string };

export function HostedPromptInputBar({ draftKey, ...props }: HostedPromptInputBarProps) {
  return <PromptInputBar {...props} draft={useComposerDraft(draftKey)} />;
}

export function HostedConversationView(props: Omit<ComponentProps<typeof ConversationView>, 'draft'>) {
  return <ConversationView {...props} draft={useComposerDraft(props.sessionId)} />;
}

export function HostedSubagentChat(props: Omit<ComponentProps<typeof SubagentChat>, 'draft'>) {
  return <SubagentChat {...props} draft={useComposerDraft(props.sessionId)} />;
}
