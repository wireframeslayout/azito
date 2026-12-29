import type { FastifyReply } from 'fastify';

/**
 * `work`, told through its signal to stop when the connection closes before the answer was sent. Work that stopped for that has
 * nobody to answer: the reply is taken over, so nothing is sent or reported as an error. Any other failure is thrown as usual.
 */
export async function answerUnlessGone<T>(reply: FastifyReply, work: (signal: AbortSignal) => Promise<T>): Promise<T | FastifyReply> {
  const gone = new AbortController();
  const abortIfUnanswered = (): void => {
    if (!reply.raw.writableEnded) gone.abort();
  };
  // `request.raw` closes once its body has been read, so it is the response that tells; it may be closed already.
  if (reply.raw.destroyed) abortIfUnanswered();
  else reply.raw.once('close', abortIfUnanswered);
  try {
    return await work(gone.signal);
  } catch (err) {
    if (!gone.signal.aborted || err !== gone.signal.reason) throw err;
    return reply.hijack();
  }
}
