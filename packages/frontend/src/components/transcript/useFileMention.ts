import { useEffect, useState } from 'react';
import { mentionAt, type Mention } from '../../lib/fileMention';

const DEBOUNCE_MS = 150;
const MAX_SHOWN = 30;

/** The files offered for the `@…` word at the caret. Nothing where there is no search, no such word, or it was dismissed. */
export function useFileMention(text: string, caret: number, search?: (query: string) => Promise<string[]>) {
  const found = search ? mentionAt(text, caret) : null;
  const key = found ? `${found.start}:${found.query}` : null;
  // `files` null: the search could not be made, which is said instead of offering nothing.
  const [result, setResult] = useState<{ key: string; files: string[] | null } | null>(null);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [highlight, setHighlight] = useState(0);
  const mention: Mention | null = found && found.query !== '' && found.start !== dismissed ? found : null;

  useEffect(() => {
    setHighlight(0);
    if (!search || !mention || key === null) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      search(mention.query).then(
        (files) => { if (!cancelled) setResult({ key, files: files.slice(0, MAX_SHOWN) }); },
        () => { if (!cancelled) setResult({ key, files: null }); },
      );
    }, DEBOUNCE_MS);
    return () => { cancelled = true; clearTimeout(timer); };
    // The word decides: `search` may be a new function at every render.
  }, [key]);

  const failed = !!mention && result?.key === key && result.files === null;
  const files = (mention && result?.key === key ? result.files : null) ?? [];
  return {
    mention: files.length > 0 ? mention : null,
    failed,
    files,
    highlight: Math.min(highlight, Math.max(files.length - 1, 0)),
    move: (by: number) => setHighlight((i) => Math.min(Math.max(i + by, 0), files.length - 1)),
    dismiss: () => setDismissed(found?.start ?? null),
  };
}
