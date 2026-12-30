export interface GitName {
  /** The name; as git wrote it, in quotes, where its bytes are not UTF-8. */
  text: string;
  /** As git wrote it: what a command that takes quoted names is given. */
  written: string;
  /** The name is not UTF-8: no file API can be asked for it. */
  bytesOnly: boolean;
}

const ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };

/** Reads a path as git writes it with `core.quotepath`: plain, or in quotes with C escapes, each other byte in octal. */
export function unquoteGitPath(written: string): GitName {
  if (!written.startsWith('"')) return { text: written, written, bytesOnly: false };
  const bytes: number[] = [];
  const body = written.slice(1, -1);
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== '\\') {
      bytes.push(body.charCodeAt(i));
      continue;
    }
    const octal = /^[0-7]{3}/.exec(body.slice(i + 1));
    const code = octal ? parseInt(octal[0], 8) : ESCAPES[body[i + 1]];
    if (code === undefined) throw new Error('git quoted a path in an unexpected form');
    bytes.push(code);
    i += octal ? 3 : 1;
  }
  const raw = Buffer.from(bytes);
  const text = raw.toString('utf8');
  const bytesOnly = !Buffer.from(text, 'utf8').equals(raw);
  return { text: bytesOnly ? written : text, written, bytesOnly };
}
