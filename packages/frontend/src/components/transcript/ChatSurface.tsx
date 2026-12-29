import { useRef, type ReactNode, type Ref } from 'react';
import TranscriptLog, { type TranscriptLogProps } from './TranscriptLog';
import { MediaLightboxProvider } from './mediaLightbox';
import './transcript.css';

interface ChatSurfaceProps {
  /** The top of the screen: a conversation's header, or nothing. */
  header?: ReactNode;
  /** Under the header, never covered: a refusal or a notice about the conversation. */
  notice?: ReactNode;
  log: TranscriptLogProps;
  /** Between the log and the input: a choice the conversation offers (e.g. open in CLI). */
  afterLog?: ReactNode;
  /** The input of the conversation, or nothing where it cannot be typed in yet. */
  composer?: ReactNode;
  /** Dialogs and other overlays of the screen. */
  children?: ReactNode;
  /** A subagent's conversation over everything under the header and the notice; what it covers stays as it is, out of reach. */
  cover?: ReactNode;
  /** The part under the header: what a person sees of this conversation, and not while it is covered. */
  bodyRef?: Ref<HTMLDivElement>;
  /** The conversation identity and whether its tab is currently selected. */
  conversationKey?: string;
  isVisible?: boolean;
}

/** The common frame of a conversation, used by both chat entry points: header, log, input, overlays. */
export default function ChatSurface({ header, notice, log, afterLog, composer, children, cover, bodyRef, conversationKey = 'default', isVisible = true }: ChatSurfaceProps) {
  const covered = Boolean(cover);
  const surfaceRef = useRef<HTMLDivElement>(null);
  return (
    <MediaLightboxProvider conversationKey={conversationKey} isVisible={isVisible} surfaceRef={surfaceRef}>
      <div className="chat-session" ref={surfaceRef}>
        {header}
        {notice}
        <div className="chat-body">
          <div className={covered ? 'chat-body-main is-covered' : 'chat-body-main'} ref={bodyRef} inert={covered}>
            <TranscriptLog {...log} />
            {afterLog}
            {composer}
          </div>
          {covered && <div className="chat-body-cover">{cover}</div>}
        </div>
        {children}
      </div>
    </MediaLightboxProvider>
  );
}
