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

// The window inputs keep their text under the same key as in the panel.
export function HostedPromptInputBar(props: Omit<ComponentProps<typeof PromptInputBar>, 'draft'>) {
  return <PromptInputBar {...props} draft={useComposerDraft(`window-${props.windowId}`)} />;
}

export function HostedConversationView(props: Omit<ComponentProps<typeof ConversationView>, 'draft'>) {
  return <ConversationView {...props} draft={useComposerDraft(`window-${props.windowId}`)} />;
}

export function HostedSubagentChat(props: Omit<ComponentProps<typeof SubagentChat>, 'draft'>) {
  return <SubagentChat {...props} draft={useComposerDraft(`window-${props.windowId}`)} />;
}
