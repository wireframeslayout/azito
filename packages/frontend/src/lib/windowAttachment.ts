import { postFormWithProgress } from '../api/client';
import { contractPath } from '../api/contractClient';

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
  /** `unsafe_folder`: why, as a code (`link`, `not_directory`, `missing`, `open_permissions`, `outside`, `permission_denied`, `cannot_create`). */
  problem?: string;
}

/** An upload the server (or the network) refused. `code` is the server's `error`; `maxBytes` accompanies `too_large`, `problem` `unsafe_folder`. */
export class WindowAttachmentError extends Error {
  constructor(readonly code: string, readonly maxBytes?: number, readonly problem?: string) {
    super(code);
    this.name = 'WindowAttachmentError';
  }
}

function isStored(body: WindowAttachment | WindowAttachmentErrorBody): body is WindowAttachment {
  return 'path' in body;
}

export interface UploadOptions {
  /** How much has gone, 0 to 1. */
  onProgress: (fraction: number) => void;
  signal: AbortSignal;
}

async function uploadAttachment(url: string, file: File, options: UploadOptions): Promise<WindowAttachment> {
  const form = new FormData();
  form.append('file', file);
  const { body } = await postFormWithProgress<WindowAttachment | WindowAttachmentErrorBody>(url, form, options);
  if (!isStored(body)) throw new WindowAttachmentError(body.error, body.maxBytes, body.problem);
  return body;
}

/** Uploads one file to the host of a window (`POST /api/windows/:id/attachments`) and returns where it was put. Rejects with {@link WindowAttachmentError}. */
export function uploadWindowAttachment(windowId: number, file: File, options: UploadOptions): Promise<WindowAttachment> {
  return uploadAttachment(contractPath('POST /api/windows/:id/attachments', { params: { id: String(windowId) } }), file, options);
}

/** The same for a conversation (`POST /api/sessions/:id/attachments`). */
export function uploadSessionAttachment(sessionId: number, file: File, options: UploadOptions): Promise<WindowAttachment> {
  return uploadAttachment(contractPath('POST /api/sessions/:id/attachments', { params: { id: String(sessionId) } }), file, options);
}
