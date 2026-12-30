export type MarkdownViewMode = 'source' | 'preview' | 'split';

const KEY = 'azito-md-view-mode';

/** How Markdown is shown in an editor, as this browser was last left; null while nothing was chosen. */
export function readMarkdownViewMode(): MarkdownViewMode | null {
  const value = localStorage.getItem(KEY);
  return value === 'source' || value === 'split' || value === 'preview' ? value : null;
}

export function writeMarkdownViewMode(mode: MarkdownViewMode): void {
  localStorage.setItem(KEY, mode);
}
