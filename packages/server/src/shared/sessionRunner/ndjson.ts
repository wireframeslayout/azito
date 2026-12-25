/** Splits a byte stream into newline-delimited JSON objects. A line that is not a JSON object is reported, never skipped. */
export function createLineReader(
  onObject: (value: Record<string, unknown>) => void,
  onInvalid: (line: string) => void,
): (chunk: Buffer | string) => void {
  let pending: Buffer = Buffer.alloc(0);
  return (chunk) => {
    pending = Buffer.concat([pending, typeof chunk === 'string' ? Buffer.from(chunk) : chunk]);
    let from = 0;
    for (;;) {
      const at = pending.indexOf(0x0a, from);
      if (at < 0) break;
      const line = pending.subarray(from, at).toString('utf8').trim();
      from = at + 1;
      if (line === '') continue;
      const value = parseObject(line);
      if (value) onObject(value);
      else onInvalid(line);
    }
    pending = pending.subarray(from);
  };
}

export function parseObject(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
