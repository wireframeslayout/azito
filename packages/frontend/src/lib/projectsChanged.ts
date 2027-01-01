/**
 * プロジェクトの作成/更新/削除を、既にマウント済みの ProjectSidebar 等に即時通知するための
 * 共有イベント。CustomEvent ではなく Event で十分（detail 不要 = 対象を選ばず全再取得させる）。
 */
export const PROJECTS_CHANGED_EVENT = 'azito:projects-changed';

export function notifyProjectsChanged(): void {
  window.dispatchEvent(new Event(PROJECTS_CHANGED_EVENT));
}

/** A project is gone: what shows it is closed. The detail is its ID. */
export const PROJECT_DELETED_EVENT = 'azito:project-deleted';

export function notifyProjectDeleted(projectId: number): void {
  window.dispatchEvent(new CustomEvent<number>(PROJECT_DELETED_EVENT, { detail: projectId }));
}
