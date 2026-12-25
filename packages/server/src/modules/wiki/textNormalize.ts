/** Full-width / half-width forms and letter case do not matter to a search or to a comparison of lines. */
export function normalizeText(text: string): string {
  return text.normalize('NFKC').toLowerCase();
}
