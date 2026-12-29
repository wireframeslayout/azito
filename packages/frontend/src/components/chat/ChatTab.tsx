import ReadScopeGate from '../ReadScopeGate';
import ChatList from './ChatList';
import ChatSessionView from './ChatSessionView';
import './chat.css';
import '../transcript/transcript.css';

interface ChatTabProps {
  projectId: number;
  isVisible?: boolean;
  /** Not set: the project's list of conversations. */
  sessionId?: number;
  onOpenSession: (sessionId: number, title: string | null) => void;
  onTitle: (title: string) => void;
}

export default function ChatTab({ projectId, sessionId, isVisible, onOpenSession, onTitle }: ChatTabProps) {
  // Conversations are for those who may operate: a `read` device is told so instead of being refused.
  return (
    <ReadScopeGate>
      {sessionId === undefined
        ? <ChatList projectId={projectId} onOpen={onOpenSession} />
        : <ChatSessionView key={sessionId} sessionId={sessionId} isVisible={isVisible} onTitle={onTitle} onOpenSession={onOpenSession} />}
    </ReadScopeGate>
  );
}
