// The trigram index cannot look up one or two characters (most Japanese words). A second index holds every pair of
// neighbouring characters of a page, so that such a term is looked up too instead of reading every page.

const HEX_DIGITS = 6;

/** A character as letters and digits only: the tokenizer of the index would drop anything else. */
const codeOf = (char: string): string => char.codePointAt(0)!.toString(16).padStart(HEX_DIGITS, '0');

/** The distinct pairs of the (normalized) texts as index tokens. Every character starts one, the last with a line break. */
export function pairTokens(texts: string[]): string {
  const pairs = new Set<string>();
  for (const text of texts) {
    const chars = [...`${text}\n`];
    for (let i = 0; i + 1 < chars.length; i++) pairs.add(`p${codeOf(chars[i])}${codeOf(chars[i + 1])}`);
  }
  return [...pairs].join(' ');
}

/** The query for a term of one or two characters. */
export function pairQuery(term: string): string {
  const chars = [...term];
  const prefix = `p${chars.map(codeOf).join('')}`;
  return chars.length === 1 ? `"${prefix}"*` : `"${prefix}"`;
}
