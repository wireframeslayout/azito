import { SessionError } from '../modules/sessions/Session';
import { assertTrusted, type StartLocationPolicy } from '../modules/sessions/StartLocationPolicy';
import type { SqliteSessionRepository } from '../modules/sessions/SqliteSessionRepository';
import type { ProjectFolderRefusal } from '../modules/workflows/start/resolveRunTarget';

/** What the start of a conversation says about the project's folder, asked for a workflow run before it is started. */
export function projectFolderRefusal(
  locations: Pick<StartLocationPolicy, 'resolve'>, sessions: Pick<SqliteSessionRepository, 'isTrusted'>,
): ProjectFolderRefusal {
  return async (projectId, serverName) => {
    try {
      const location = await locations.resolve(projectId, serverName, null);
      assertTrusted(sessions, projectId, location.server.name, location.root);
      return null;
    } catch (err) {
      if (!(err instanceof SessionError)) throw err;
      const { path } = err.details;
      return { code: err.code, message: err.message, ...(typeof path === 'string' && { detail: path }) };
    }
  };
}
