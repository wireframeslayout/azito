/** The project a new thread was last made with. IDs only: nothing that was written or named. */
export interface NewThreadChoice {
  /** Where the first conversation runs; also the thread's project unless `cross`. */
  projectId: number;
  cross: boolean;
}

const KEY = 'azito.frame.next.newThread';

export function loadNewThreadChoice(): NewThreadChoice | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<NewThreadChoice & { v: number }> | null;
    return saved?.v === 1 && Number.isInteger(saved.projectId) ? { projectId: saved.projectId!, cross: saved.cross === true } : null;
  } catch {
    return null;
  }
}

export function saveNewThreadChoice({ projectId, cross }: NewThreadChoice): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ v: 1, projectId, cross }));
  } catch { /* a preference only */ }
}

/** What is chosen to begin with, of the projects there are: the saved one, else the one last used, else the first. */
export function initialChoice(saved: NewThreadChoice | null, recentIds: readonly number[], projectIds: readonly number[]): NewThreadChoice | null {
  const projectId = [saved?.projectId, ...recentIds, projectIds[0]].find((id) => id !== undefined && projectIds.includes(id));
  return projectId === undefined ? null : { projectId, cross: saved?.cross ?? false };
}
