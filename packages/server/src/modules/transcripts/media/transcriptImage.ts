import { SHOWN_IMAGE_TYPES } from '@azito/shared';
import { isRecord } from '../sources/entryHelpers';
import { readChunk } from '../sources/jsonlWindowReader';
import type { TranscriptBlock } from '../sources/TranscriptSource';
import { MediaTooLargeError, MAX_MEDIA_BYTES } from './mediaLimits';
import { SNIFF_BYTES, sniffMediaType } from './sniffMediaType';

/** The longest record line an image is read from: its base64 and what stands beside it. */
const MAX_LINE_BYTES = 48 * 1024 * 1024;
const LINE_CHUNK_BYTES = 1024 * 1024;
const DATA_URL = /^data:[^;,]*;base64,/;

/** The base64 of a content item that holds an image (Claude Code `image`, Codex `input_image`); null for anything else. */
export function imageData(item: unknown): string | null {
  if (!isRecord(item)) return null;
  if (item.type === 'image') {
    const { source } = item;
    return isRecord(source) && source.type === 'base64' && typeof source.data === 'string' ? source.data : null;
  }
  if (item.type !== 'input_image' || typeof item.image_url !== 'string') return null;
  const prefix = DATA_URL.exec(item.image_url);
  return prefix ? item.image_url.slice(prefix[0].length) : null;
}

function decodedSize(data: string): number {
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  return Math.floor((data.length * 3) / 4) - padding;
}

/** How an image of a record stands in the entries: without its bytes. */
export function imageBlock(data: string, mediaId: string): TranscriptBlock {
  const sniffed = sniffMediaType(Buffer.from(data.slice(0, Math.ceil(SNIFF_BYTES / 3) * 4), 'base64'));
  const shown = sniffed !== null && SHOWN_IMAGE_TYPES.has(sniffed);
  return {
    kind: 'media', mediaId, size: decodedSize(data),
    name: shown ? `image.${sniffed.slice('image/'.length)}` : 'image',
    mediaType: shown ? sniffed : 'application/octet-stream',
    state: shown ? 'ready' : 'unsupported',
  };
}

/** The line that starts at `offset`; null when no line starts there. */
export function readLineAt(fd: number, size: number, offset: number): string | null {
  if (offset >= size) return null;
  if (offset > 0 && readChunk(fd, size, offset - 1, 1)[0] !== 0x0a) return null;
  const chunks: Buffer[] = [];
  for (let at = offset; at < size; at += LINE_CHUNK_BYTES) {
    if (at - offset > MAX_LINE_BYTES) throw new MediaTooLargeError();
    const chunk = readChunk(fd, size, at, LINE_CHUNK_BYTES);
    const newline = chunk.indexOf(0x0a);
    chunks.push(newline === -1 ? chunk : chunk.subarray(0, newline));
    if (newline !== -1) break;
  }
  return Buffer.concat(chunks).toString('utf-8');
}

/** The bytes of the image at `index` (and `inner`, within a tool result) of a record's content. */
export function imageAt(content: unknown, index: number, inner: number | null): Buffer | null {
  if (!Array.isArray(content)) return null;
  let item: unknown = content[index];
  if (inner !== null) {
    if (!isRecord(item) || !Array.isArray(item.content)) return null;
    item = item.content[inner];
  }
  const data = imageData(item);
  if (data === null) return null;
  if (decodedSize(data) > MAX_MEDIA_BYTES) throw new MediaTooLargeError();
  return Buffer.from(data, 'base64');
}
