/** The largest picture or file that is given out: above what an upload takes (25 MB). */
export const MAX_MEDIA_BYTES = 32 * 1024 * 1024;

export class MediaTooLargeError extends Error {
  constructor() {
    super('The media is too large to be given out');
    this.name = 'MediaTooLargeError';
  }
}
