import { uploadFile } from '../api/client';

export interface WindowAttachment {
  /** Absolute path on the window's host. */
  path: string;
  name: string;
  size: number;
}

/** What the server answers for a refused upload (`error` is a code, or the reason in words for a host that cannot be reached or is not supported). */
interface WindowAttachmentErrorBody {
  error: string;
  maxBytes?: number;
}

/** An upload the server (or the network) refused. `code` is the server's `error`; `maxBytes` accompanies `too_large`. */
export class WindowAttachmentError extends Error {
  constructor(readonly code: string, readonly maxBytes?: number) {
    super(code);
    this.name = 'WindowAttachmentError';
  }
}

function isStored(body: WindowAttachment | WindowAttachmentErrorBody): body is WindowAttachment {
  return 'path' in body;
}

/** Uploads one file to the host of a window (`POST /api/windows/:id/attachments`) and returns where it was put. Rejects with {@link WindowAttachmentError}. */
export async function uploadWindowAttachment(windowId: number, file: File): Promise<WindowAttachment> {
  const body = await uploadFile<WindowAttachment | WindowAttachmentErrorBody>(`/windows/${windowId}/attachments`, file);
  if (!isStored(body)) throw new WindowAttachmentError(body.error, body.maxBytes);
  return body;
}

/** The files a drag carries; a tab being dragged (`application/x-azito-tab`) is not one. */
export function isFileDrag(dataTransfer: Pick<DataTransfer, 'types'>): boolean {
  const types = Array.from(dataTransfer.types);
  return types.includes('Files') && !types.includes('application/x-azito-tab');
}

export interface InsertedText {
  text: string;
  /** Where the caret goes: just after the inserted path. */
  caret: number;
}

const isWhitespace = (ch: string): boolean => /\s/.test(ch);

/**
 * Puts `inserted` over the selection `[start, end)` of `text`, with a space on a side only when the neighbouring character is not
 * whitespace (so paths of several files are separated, and a path never sticks to a word).
 */
export function insertAtSelection(text: string, start: number, end: number, inserted: string): InsertedText {
  const before = text.slice(0, start);
  const after = text.slice(end);
  const lead = before !== '' && !isWhitespace(before[before.length - 1]) ? ' ' : '';
  const trail = after !== '' && !isWhitespace(after[0]) ? ' ' : '';
  const insertion = lead + inserted + trail;
  return { text: before + insertion + after, caret: before.length + lead.length + inserted.length + trail.length };
}
