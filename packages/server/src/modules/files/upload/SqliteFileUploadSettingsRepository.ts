import type { Database } from 'better-sqlite3';

export const MIN_UPLOAD_FILE_SIZE = 1024 * 1024;
export const MAX_UPLOAD_FILE_SIZE = 1024 * 1024 * 1024;

export interface FileUploadSettings {
  /** The most bytes one uploaded file may have. */
  maxFileSize: number;
}

export class SqliteFileUploadSettingsRepository {
  constructor(private readonly db: Database) {}

  get(): FileUploadSettings {
    const row = this.db.prepare('SELECT max_file_size FROM file_upload_settings WHERE id = 1').get() as { max_file_size: number };
    return { maxFileSize: row.max_file_size };
  }

  update(settings: FileUploadSettings): void {
    this.db.prepare('UPDATE file_upload_settings SET max_file_size = ? WHERE id = 1').run(settings.maxFileSize);
  }
}
