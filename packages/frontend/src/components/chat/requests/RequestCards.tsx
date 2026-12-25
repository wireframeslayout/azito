import { useRef } from 'react';
import PermissionRequestCard from './PermissionRequestCard';
import QuestionRequestCard from './QuestionRequestCard';
import type { SessionRequest } from '../sessionTypes';

interface RequestCardsProps {
  sessionId: number;
  requests: readonly SessionRequest[];
  latestTurnId: number | null;
  onSettled: () => void;
}

/**
 * The questions and permission requests of a conversation: those waiting, and those of the latest message that closed while they
 * were on this screen, so that the person sees what became of them. The input of a request is kept, since the hub drops it once it
 * is closed.
 */
export default function RequestCards({ sessionId, requests, latestTurnId, onSettled }: RequestCardsProps) {
  const inputs = useRef(new Map<number, Record<string, unknown> | null>());
  for (const request of requests) {
    if (request.input && (request.state === 'open' || request.state === 'answered')) inputs.current.set(request.id, request.input);
  }
  const shown = requests.filter((request) => inputs.current.has(request.id)
    && (request.state === 'open' || request.state === 'answered' || request.turnId === null || request.turnId === latestTurnId));
  // Only what is on the screen is held: the inputs can be large, and a chat long.
  const held = new Set(shown.map((request) => request.id));
  for (const id of inputs.current.keys()) if (!held.has(id)) inputs.current.delete(id);
  return shown.map((request) => {
    const Card = request.kind === 'question' ? QuestionRequestCard : PermissionRequestCard;
    return <Card key={request.id} sessionId={sessionId} request={request} input={inputs.current.get(request.id) ?? null} onSettled={onSettled} />;
  });
}
