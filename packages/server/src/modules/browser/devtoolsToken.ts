import { signUrlToken, verifyUrlToken } from '../../shared/auth/signedUrl';

const SCOPE = 'devtools';
/** A DevTools window stays open and loads modules as it is used: a working day, then it is opened again. */
const TTL_MS = 24 * 60 * 60 * 1000;
/** The first segment of the path: every file the frontend asks for relative to its page carries it too. */
const SEGMENT = /^~([^/]+)\//;

/**
 * The credential of `/devtools-fe/*`. The DevTools frontend is opened by navigating to it and then loads many files, none of
 * which can send an Authorization header, so the path itself carries a short-lived signature. Only who may call
 * `GET /api/browser/devtools` is given such a path.
 */
export class DevtoolsToken {
  constructor(private readonly key: Buffer) {}

  issueSegment(now: number = Date.now()): string {
    return `~${signUrlToken(this.key, SCOPE, SCOPE, now + TTL_MS)}`;
  }

  /** `path` is what follows `/devtools-fe/`. */
  accepts(path: string, now: number = Date.now()): boolean {
    const token = SEGMENT.exec(path)?.[1];
    return token !== undefined && verifyUrlToken(this.key, token, SCOPE, now) !== null;
  }

  /** The path without the signature segment. */
  static strip(path: string): string {
    return path.replace(SEGMENT, '');
  }
}
