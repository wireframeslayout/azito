// `azt.<kind>.<subjectId>.<secret>` — the shape shared by the capability tokens whose secret is only kept as a hash.
// The id is bounded to 15 digits so it is always a safe integer (see Issue #28 third-party review finding 4: an unbounded
// digit string reached better-sqlite3 and threw a 500 instead of a clean 401).

export interface ParsedCapabilityToken {
  subjectId: number;
  secret: string;
}

export interface CapabilityTokenFormat {
  /** Parses a `Bearer azt.<kind>.<id>.<secret>` Authorization header; null for any other shape. */
  parseHeader(authHeader: string | undefined): ParsedCapabilityToken | null;
  format(subjectId: number, secret: string): string;
}

export function createCapabilityTokenFormat(kind: 'task' | 'client' | 'session'): CapabilityTokenFormat {
  const pattern = new RegExp(`^azt\\.${kind}\\.(\\d{1,15})\\.([0-9a-f]{64})$`);
  return {
    parseHeader(authHeader) {
      if (!authHeader) return null;
      const parts = authHeader.split(' ');
      if (parts.length !== 2 || parts[0] !== 'Bearer') return null;
      const match = pattern.exec(parts[1]);
      if (!match) return null;
      const subjectId = Number(match[1]);
      if (!Number.isSafeInteger(subjectId) || subjectId <= 0) return null;
      return { subjectId, secret: match[2] };
    },
    format: (subjectId, secret) => `azt.${kind}.${subjectId}.${secret}`,
  };
}
