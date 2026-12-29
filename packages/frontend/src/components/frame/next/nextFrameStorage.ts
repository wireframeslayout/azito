const PROJECT_KEY = 'azito.frame.next.activeProject';

export function readNextProjectId(): string | null {
  try {
    return localStorage.getItem(PROJECT_KEY);
  } catch {
    return null;
  }
}

export function saveNextProjectId(projectId: string): void {
  try {
    localStorage.setItem(PROJECT_KEY, projectId);
  } catch {
    // Kept for this display only; that the browser cannot save is said when the frame is switched.
  }
}
