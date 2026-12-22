/** A name an upload may take on disk or in storage: NFC, no separator, control character or leading dot; empty becomes `file`. */
export function sanitizeFileName(raw: string): string {
  const nfc = raw.normalize('NFC');
  return nfc
    .replace(/[/\\]/g, '_')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/^\.+/, '')
    .trim() || 'file';
}
