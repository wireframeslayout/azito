import ReadScopeGate from '../ReadScopeGate';
import ChatList from './ChatList';
import ChatSessionView from './ChatSessionView';
import './chat.css';
import '../transcript/transcript.css';

interface ChatTabProps {
  projectId: number;
  /** Not set: the project's list of conversations. */
  sessionId?: number;
  onOpenSession: (sessionId: number, title: string | null) => void;
  onTitle: (title: string) => void;
}

export default function ChatTab({ projectId, sessionId, onOpenSession, onTitle }: ChatTabProps) {
  // Conversations are for those who may operate: a `read` device is told so instead of being refused.
  return (
    <ReadScopeGate>
      {sessionId === undefined
        ? <ChatList projectId={projectId} onOpen={onOpenSession} />
        : <ChatSessionView key={sessionId} sessionId={sessionId} onTitle={onTitle} onOpenSession={onOpenSession} />}
    </ReadScopeGate>
  );
}
