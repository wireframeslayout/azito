import { useRef } from 'react';
import PermissionRequestCard from './PermissionRequestCard';
import QuestionRequestCard from './QuestionRequestCard';
import type { SessionRequest } from '../sessionTypes';

/**
 * The questions and permission requests of a conversation: those waiting, and those that closed while they were on this screen, so
 * that the person sees what became of them. The input of a request is kept, since the hub drops it once it is closed.
 */
export default function RequestCards({ sessionId, requests, onSettled }: { sessionId: number; requests: readonly SessionRequest[]; onSettled: () => void }) {
  const inputs = useRef(new Map<number, Record<string, unknown> | null>());
  for (const request of requests) {
    if (request.input && (request.state === 'open' || request.state === 'answered')) inputs.current.set(request.id, request.input);
  }
  return requests.filter((request) => inputs.current.has(request.id)).map((request) => {
    const Card = request.kind === 'question' ? QuestionRequestCard : PermissionRequestCard;
    return <Card key={request.id} sessionId={sessionId} request={request} input={inputs.current.get(request.id) ?? null} onSettled={onSettled} />;
  });
}
