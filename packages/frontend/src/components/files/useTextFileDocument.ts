import { useCallback, useEffect, useRef, useState } from 'react';
import type { FilesBackend, FileReadResult, GoneFile, TextUnavailable } from './backend/FilesBackend';
import { restoreLineEndings, toLF } from '../../utils/lineEndings';

type TextResult = Extract<FileReadResult, { kind: 'text' }>;

/**
 * `document.content` is the text as the file has it; `content`, the text being written, has LF line endings only. A save
 * gives it the endings of `document.content` back.
 */
export function useTextFileDocument(backend: Pick<FilesBackend, 'source' | 'read' | 'save'>, path: string, onDirtyChange?: (dirty: boolean) => void) {
  const [document, setDocument] = useState<TextResult | null>(null);
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState<TextUnavailable | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [loadRevision, setLoadRevision] = useState(0);
  const [conflict, setConflict] = useState<FileReadResult | null | undefined>(undefined);
  const [gone, setGone] = useState<GoneFile>();
  const contentRef = useRef(content);
  const documentRef = useRef(document);
  documentRef.current = document;
  const generation = useRef(0);
  const savingRef = useRef<number | null>(null);
  /** Text put over the document, to be saved also where it reads the same. */
  const [putOver, setPutOver] = useState(false);
  const dirty = document !== null && (content !== toLF(document.content) || putOver);
  const backendRef = useRef(backend);
  backendRef.current = backend;
  const source = backend.source;
  const notifyRef = useRef(onDirtyChange);
  notifyRef.current = onDirtyChange;
  useEffect(() => { notifyRef.current?.(dirty); }, [dirty]);

  const load = useCallback(async () => {
    const current = ++generation.current;
    setLoading(true); setError(null); setUnavailable(null); setSaved(false);
    try {
      const result = await backendRef.current.read(path);
      if (generation.current !== current) return;
      if (result.kind === 'unavailable') { setDocument(null); setUnavailable(result); }
      else { setDocument(result); contentRef.current = toLF(result.content); setContent(contentRef.current); setLoadRevision((revision) => revision + 1); }
      setConflict(undefined); setPutOver(false);
    } catch (err) {
      if (generation.current === current) setError(err instanceof Error ? err.message : String(err));
    } finally { if (generation.current === current) setLoading(false); }
  }, [source, path]);

  useEffect(() => { setDocument(null); setContent(''); setSaving(false); setPutOver(false); savingRef.current = null; contentRef.current = ''; void load(); return () => { generation.current++; }; }, [load]);
  const change = useCallback((value: string) => { contentRef.current = value; setContent(value); setSaved(false); }, []);
  const save = useCallback(async (force = false) => {
    if (!document || savingRef.current !== null) return;
    const current = generation.current;
    const snapshot = contentRef.current;
    savingRef.current = current; setSaving(true); setError(null);
    try {
      const written = restoreLineEndings(document.content, snapshot).text;
      const result = await backendRef.current.save(path, written, document.version, force);
      if (generation.current !== current) return;
      if (result.kind === 'conflict') { setGone(result.gone); setConflict(result.latest); }
      else { setDocument({ ...document, content: written, version: result.version }); setConflict(undefined); setPutOver(false); setSaved(contentRef.current === snapshot); }
    } catch (err) {
      if (generation.current === current) setError(err instanceof Error ? err.message : String(err));
    } finally { if (savingRef.current === current) savingRef.current = null; if (generation.current === current) setSaving(false); }
  }, [path, document]);
  const refreshes = useRef(0);
  /**
   * Reads again while the text stays on screen and can be written in. Resolves to true when the answer was left unused
   * because something had been written or saved meanwhile, or `mayReplace`, asked just before the text is replaced, said no.
   */
  const refresh = useCallback(async (mayReplace: () => boolean) => {
    const current = generation.current;
    const mine = ++refreshes.current;
    const before = documentRef.current;
    const superseded = () => generation.current !== current || refreshes.current !== mine;
    try {
      const result = await backendRef.current.read(path);
      if (superseded()) return false;
      if (documentRef.current !== before || savingRef.current !== null || !before || contentRef.current !== toLF(before.content)) return true;
      if (result.kind === 'unavailable') { setError(result.message); return false; }
      if (!mayReplace()) return true;
      setDocument(result); contentRef.current = toLF(result.content); setContent(contentRef.current);
      setError(null); setSaved(false); setLoadRevision((revision) => revision + 1);
    } catch (err) {
      if (!superseded()) setError(err instanceof Error ? err.message : String(err));
    }
    return false;
  }, [source, path]);
  /** Puts `text` into the document as something written over `base`, which is what a save is then made against. */
  const writeOver = useCallback((base: TextResult, text: string) => {
    documentRef.current = base; setDocument(base);
    contentRef.current = toLF(text); setContent(contentRef.current);
    setConflict(undefined); setSaved(false); setPutOver(true);
  }, []);
  const restore = useCallback(() => {
    if (!document || documentRef.current !== document || savingRef.current !== null || conflict !== undefined) return false;
    contentRef.current = toLF(document.content); setContent(contentRef.current); setSaved(false); setPutOver(false);
    return true;
  }, [document, conflict]);
  return { restore, refresh, writeOver, document, content, loading, error, unavailable, saving, saved, dirty, conflict, gone: conflict === undefined ? undefined : gone, change, save, reload: load, loadRevision };
}
