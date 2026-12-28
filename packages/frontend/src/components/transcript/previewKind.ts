import { filePreviewKind } from '../preview/filePreviewKind';

export type AttachmentPreviewKind = 'pdf' | 'docx' | 'pptx' | 'video' | 'audio' | 'text';

const TEXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|log|yaml|yml|toml|ini|xml|html|css|js|jsx|ts|tsx|py|rb|go|rs|java|c|h|cpp|sh|sql|diff|patch)$/i;

/** How a chip can show a file without writing to it; null: it can only be saved. */
export function attachmentPreviewKind(name: string): AttachmentPreviewKind | null {
  if (/\.pdf$/i.test(name)) return 'pdf';
  const kind = filePreviewKind(name);
  if (kind === 'docx' || kind === 'pptx' || kind === 'video' || kind === 'audio') return kind;
  return TEXT.test(name) ? 'text' : null;
}
