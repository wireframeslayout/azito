export type WorkspaceFrame = 'current' | 'next';

export const FRAME_STORAGE_KEY = 'azito.workspaceFrame';

/** An unknown or unreadable value is the current screen. */
export function readFrameChoice(): WorkspaceFrame {
  try {
    return localStorage.getItem(FRAME_STORAGE_KEY) === 'next' ? 'next' : 'current';
  } catch {
    return 'current';
  }
}

/** False when the browser cannot keep it: the choice then lasts until the next reload. */
export function saveFrameChoice(frame: WorkspaceFrame): boolean {
  try {
    localStorage.setItem(FRAME_STORAGE_KEY, frame);
    return true;
  } catch {
    return false;
  }
}
