/**
 * `Content-Disposition` for a download under any name. A header holds only Latin-1 and the quoted form no `"` or `\\`, so the
 * plain part is an ASCII stand-in and the real name goes in `filename*` (RFC 6266 / 8187), which browsers prefer.
 */
export function attachmentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
