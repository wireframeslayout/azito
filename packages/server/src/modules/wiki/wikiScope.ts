// Which folders exist for whom. Every entrance of the services goes through here.
import { createHash } from 'node:crypto';
import { WikiError, type WikiAccess, type WikiProjectDirectory, type WikiProjectRef, type WikiScope } from './wikiTypes';

export const GLOBAL_FOLDER = 'global';

/** `project-<id>-<hash of id and creation time>`: a database of another generation that reuses the id gets another folder. */
export function projectFolder(project: WikiProjectRef): string {
  const hash = createHash('sha256').update(`${project.id}:${project.createdAt}`).digest('hex').slice(0, 12);
  return `project-${project.id}-${hash}`;
}

function assertAccess(access: WikiAccess, projectId: number): void {
  if (access.role === 'session' && access.projectId !== projectId) {
    throw new WikiError(403, 'scope_forbidden', 'This conversation can only use the wiki of its own project and the global wiki');
  }
}

export function assertOperator(access: WikiAccess): void {
  if (access.role !== 'operator') throw new WikiError(403, 'operator_required', 'Only a person can do this');
}

export class WikiScopes {
  constructor(private readonly projects: WikiProjectDirectory) {}

  folderOf(access: WikiAccess, scope: WikiScope): string {
    if (scope.type === 'global') return GLOBAL_FOLDER;
    assertAccess(access, scope.projectId);
    const project = this.projects.findById(scope.projectId);
    if (!project) throw new WikiError(404, 'project_not_found', `Project ${scope.projectId} does not exist`);
    return projectFolder(project);
  }

  /** The folders a list or search covers: the global one and the project's; an operator who names none gets all. */
  visibleFolders(access: WikiAccess, projectId?: number): string[] {
    const wanted = projectId ?? (access.role === 'session' ? access.projectId : undefined);
    if (wanted !== undefined) return [GLOBAL_FOLDER, this.folderOf(access, { type: 'project', projectId: wanted })];
    return this.allFolders();
  }

  /** `scopeOf` for every folder at once, from one read of the projects. */
  scopesByFolder(): Map<string, WikiScope> {
    return new Map<string, WikiScope>([
      [GLOBAL_FOLDER, { type: 'global' }],
      ...this.projects.findAll().map((p) => [projectFolder(p), { type: 'project', projectId: p.id }] as const),
    ]);
  }

  allFolders(): string[] {
    return [GLOBAL_FOLDER, ...this.projects.findAll().map(projectFolder)];
  }

  /** Null for a folder whose project is gone. */
  scopeOf(folder: string): WikiScope | null {
    if (folder === GLOBAL_FOLDER) return { type: 'global' };
    const project = this.projects.findAll().find((p) => projectFolder(p) === folder);
    return project ? { type: 'project', projectId: project.id } : null;
  }
}
