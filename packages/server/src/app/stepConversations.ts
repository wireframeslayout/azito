import { SessionError } from '../modules/sessions/Session';
import type { SessionEvents } from '../modules/sessions/SessionEvents';
import type { SessionService } from '../modules/sessions/SessionService';
import { NoPlaceError, type StepConversations } from '../modules/workflows/steps/runtime/StepConversations';

/** The conversations of the hub as the workflow steps see them. */
export function stepConversations(service: SessionService, events: SessionEvents, haltMs: number): StepConversations {
  return {
    create: async ({ taskId, projectId, serverName, cwd, title, model, effort, permissionMode, writes }) => {
      const session = await service.create({ taskId, projectId, serverName, cwd, model, effort, permissionMode, step: { title, writes } });
      return { sessionId: session.id };
    },
    absence: (sessionId) => service.absence(sessionId),
    usable: (sessionId) => service.usable(sessionId),
    adjust: async (sessionId, { writes, ...settings }) => {
      // Before the settings: taking them in is what ends a `claude` started with other tools.
      service.setStepFileTools(sessionId, writes);
      await service.update(sessionId, settings);
    },
    send: async (sessionId, { id, text }, calledOff) => {
      try {
        await service.send(sessionId, { id, text, kind: 'step' }, calledOff);
      } catch (err) {
        if (err instanceof SessionError && err.code === 'too_many_conversations') throw new NoPlaceError(err.message);
        throw err;
      }
    },
    look: (sessionId, commandId) => service.progress(sessionId, commandId),
    hasBackground: (sessionId) => service.hasBackground(sessionId),
    stop: async (sessionId) => {
      // A hub started again may not have heard from the runner yet: what it is doing is asked before it is stopped.
      if (service.absence(sessionId) === null) await service.catchUp(sessionId);
      await service.halt(sessionId, haltMs);
    },
    release: (sessionId) => service.release(sessionId),
    releaseAfterStep: (sessionId) => service.releaseAfterStep(sessionId),
    stopMessage: async (sessionId, commandId) => { await service.interrupt(sessionId, commandId); },
    onChanged: (listener) => events.subscribe(listener),
  };
}
