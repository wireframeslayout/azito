/** An attachment's path as it stands in a message: `<root>/.azito/attachments/<folder>/<stored name>`. */
export interface AttachmentSpan {
  start: number;
  end: number;
  /** The path as written. */
  path: string;
  /** Everything before `/<folder>/<name>`. */
  root: string;
  folder: string;
  name: string;
}

const STORED_PREFIX = /^\d+_[0-9a-f]{8}_/;

/** The name a file was attached under, out of the name it is stored under. */
export const attachmentNameOf = (storedName: string): string => storedName.replace(STORED_PREFIX, '');

/** What an attachment's bytes are asked for by. */
export const attachmentMediaId = (folder: string, storedName: string): string => `att:${folder}/${storedName}`;

/** The image types a browser is given to show. SVG is not one: it can run script. */
export const SHOWN_IMAGE_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

const IMAGE_NAMES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif', heic: 'image/heic', tif: 'image/tiff', tiff: 'image/tiff',
};

/** By its name, the image type a file is meant to be; undefined when the name is no image's. */
export const imageTypeByName = (name: string): string | undefined => IMAGE_NAMES[name.split('.').pop()!.toLowerCase()];

// eslint-disable-next-line no-control-regex
const PATH_TAIL = /[\\/]\.azito[\\/]attachments[\\/](g\d+-[sw]\d+)[\\/](\d+_[0-9a-f]{8}_[^\s\\/\u0000-\u001f]+)(?!\S)/g;
/** Where an absolute path may begin (the home directory before `.azito` may hold spaces), and where a line ends. */
const PATH_START_OR_LINE_END = /\n|(?<!\S)(?:\/|[A-Za-z]:[\\/]|\\\\)/g;
/** The tags Claude Code records around a paste into its terminal. What stands inside them is the message. */
const PASTE_TAG = /<\/?pasted_content id="[^"\n]*">/g;
const EMPTY_PASTE = /^\s*<pasted_content id="([^"\n]*)">\s*<\/pasted_content id="\1">\s*$/;

/** Every attachment path written in `text`, in order. */
export function findAttachmentSpans(text: string): AttachmentSpan[] {
  if (!text.includes('.azito')) return [];
  const spans: AttachmentSpan[] = [];
  // Walked once beside the tails, so that many tails with no start of their own do not each look back over the line.
  const marks = text.matchAll(PATH_START_OR_LINE_END);
  let mark = marks.next();
  let begin: number | null = null;
  for (const tail of text.matchAll(PATH_TAIL)) {
    for (; !mark.done && mark.value.index < tail.index; mark = marks.next()) begin = mark.value[0] === '\n' ? null : mark.value.index;
    if (begin === null) continue;
    const end = tail.index + tail[0].length;
    const [, folder, name] = tail;
    const path = text.slice(begin, end);
    spans.push({ start: begin, end, path, root: path.slice(0, path.length - folder.length - name.length - 2), folder, name });
    for (; !mark.done && mark.value.index < end; mark = marks.next());
    begin = null;
  }
  return spans;
}

/** The spans, taken one after another from one side of the message, with only whitespace between them. */
function run(masked: string, spans: readonly AttachmentSpan[], side: 'leading' | 'trailing', accept: (span: AttachmentSpan) => boolean): AttachmentSpan[] {
  const taken: AttachmentSpan[] = [];
  let edge = side === 'leading' ? 0 : masked.length;
  for (const span of side === 'leading' ? spans : [...spans].reverse()) {
    const between = side === 'leading' ? masked.slice(edge, span.start) : masked.slice(span.end, edge);
    if (between.trim() !== '' || !accept(span)) break;
    taken.push(span);
    edge = side === 'leading' ? span.end : span.start;
  }
  return side === 'leading' ? taken : taken.reverse();
}

/**
 * A sent message without the attached paths that stand at its start or end; one written inside a sentence stays. `accept`
 * says whether a path is one of this conversation's attachments: it is asked only about paths that stand at an end.
 */
export function takeAttachmentPaths(text: string, accept: (span: AttachmentSpan) => boolean): { text: string; taken: AttachmentSpan[] } {
  const spans = findAttachmentSpans(text);
  if (spans.length === 0) return { text, taken: [] };
  const masked = text.replace(PASTE_TAG, (tag) => ' '.repeat(tag.length));
  const leading = run(masked, spans, 'leading', accept);
  const trailing = run(masked, spans.slice(leading.length), 'trailing', accept);
  const taken = [...leading, ...trailing];
  if (taken.length === 0) return { text, taken };

  let rest = text;
  if (trailing.length > 0) {
    const head = rest.slice(0, trailing[0].start).trimEnd();
    rest = head + rest.slice(trailing[trailing.length - 1].end);
  }
  if (leading.length > 0) {
    const tail = rest.slice(leading[leading.length - 1].end).trimStart();
    rest = rest.slice(0, leading[0].start) + tail;
  }
  return { text: rest.trim() === '' || EMPTY_PASTE.test(rest) ? '' : rest, taken };
}
