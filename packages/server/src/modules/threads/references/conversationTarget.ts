import type { HostPlatform } from '../../../shared/os/hostEnv';
import { pathApiFor } from '../../../shared/os/hostPath';
import { validateStoragePath, StorageOperationError } from '../../files/storage/storageOperations';
import { isValidPageId } from '../../wiki/pageFormat';
import { isPlainPath } from '../conversationText';
import { ThreadReferenceError } from './ThreadReference';

/** The kinds a conversation may add: a thread or a window is named by a number, which its tools do not take. */
export const CONVERSATION_REFERENCE_KINDS = ['issue', 'pull_request', 'url', 'file', 'storage', 'wiki'] as const;

export interface ConversationReference {
  kind: (typeof CONVERSATION_REFERENCE_KINDS)[number];
  target: string;
  title?: string;
}

const GLOBAL_WIKI = 'global:';

function storageKey(projectId: number, target: string): string {
  const own = `projects/${projectId}/`;
  if (target.startsWith('projects/') && !target.startsWith(own)) {
    throw new ThreadReferenceError('invalid_target', 'A storage path is one inside the storage of this conversation\'s project');
  }
  if (!isPlainPath(target)) throw new ThreadReferenceError('invalid_target', 'A storage path has no control or text-direction characters');
  try {
    return own + validateStoragePath(target.startsWith(own) ? target.slice(own.length) : target, false);
  } catch (err) {
    if (!(err instanceof StorageOperationError)) throw err;
    throw new ThreadReferenceError('invalid_target', 'The storage path of a file is written as folder/name');
  }
}

function wikiTarget(projectId: number, target: string): { projectId: number | null; pageId: string } {
  const global = target.startsWith(GLOBAL_WIKI);
  const pageId = global ? target.slice(GLOBAL_WIKI.length) : target;
  if (!isValidPageId(pageId)) throw new ThreadReferenceError('invalid_target', 'A wiki target is a page ID, or global:<page ID>');
  return { projectId: global ? null : projectId, pageId };
}

/** A relative path is left as it is, for the reference API to refuse. */
function filePath(platform: HostPlatform, target: string): string {
  if (!isPlainPath(target)) throw new ThreadReferenceError('invalid_target', 'A file path has no control or text-direction characters');
  const paths = pathApiFor(platform);
  return paths.isAbsolute(target) ? paths.normalize(target) : target;
}

/** The body of the reference API for what a conversation names: the project and the server are the conversation's. */
export function conversationReferenceBody(
  { kind, target, title }: ConversationReference,
  { projectId, serverName, platform }: { projectId: number; serverName: string; platform: HostPlatform },
): unknown {
  const targetOf = {
    issue: () => ({ url: target }),
    pull_request: () => ({ url: target }),
    url: () => ({ url: target }),
    file: () => ({ projectId, serverName, path: filePath(platform, target) }),
    storage: () => ({ projectId, key: storageKey(projectId, target) }),
    wiki: () => wikiTarget(projectId, target),
  };
  return { kind, target: targetOf[kind](), title };
}
