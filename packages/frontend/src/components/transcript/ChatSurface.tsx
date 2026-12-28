import type { ReactNode, Ref } from 'react';
import TranscriptLog, { type TranscriptLogProps } from './TranscriptLog';
import './transcript.css';

interface ChatSurfaceProps {
  /** The top of the screen: a conversation's header, or nothing. */
  header?: ReactNode;
  /** Under the header: a refusal or a notice about the conversation. */
  notice?: ReactNode;
  log: TranscriptLogProps;
  /** Between the log and the input: a choice the conversation offers (e.g. open in CLI). */
  afterLog?: ReactNode;
  /** The input of the conversation, or nothing where it cannot be typed in yet. */
  composer?: ReactNode;
  /** Dialogs and other overlays of the screen. */
  children?: ReactNode;
  rootRef?: Ref<HTMLDivElement>;
}

/** The common frame of a conversation, used by both chat entry points: header, log, input, overlays. */
export default function ChatSurface({ header, notice, log, afterLog, composer, children, rootRef }: ChatSurfaceProps) {
  return (
    <div className="chat-session" ref={rootRef}>
      {header}
      {notice}
      <TranscriptLog {...log} />
      {afterLog}
      {composer}
      {children}
    </div>
  );
}
