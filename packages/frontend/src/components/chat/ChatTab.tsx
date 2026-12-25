import ChatList from './ChatList';
import ChatSessionView from './ChatSessionView';
import './chat.css';

interface ChatTabProps {
  projectId: number;
  /** Not set: the project's list of conversations. */
  sessionId?: number;
  onOpenSession: (sessionId: number, title: string | null) => void;
}

export default function ChatTab({ projectId, sessionId, onOpenSession }: ChatTabProps) {
  return sessionId === undefined
    ? <ChatList projectId={projectId} onOpen={onOpenSession} />
    : <ChatSessionView key={sessionId} sessionId={sessionId} />;
}
