import { useEffect, useMemo, useRef, useState } from 'react';
import { decodeBase64 } from '../files/backend/binaryCodec';
import { lineEndingKind, restoreLineEndings, toLF } from '../../utils/lineEndings';
import { InvalidCsvEncodingError, parseCsv, serializeCsv, type CsvDocument } from './csvCodec';

interface Bytes {
  bytes: Uint8Array | null;
  /** The file as it was last read or saved, its content in base64. */
  document: { content: string } | null;
  loadRevision: number;
  changeBytes: (value: Uint8Array) => void;
}

/** The parsed table of a CSV document; `canSave` is false while the bytes lag behind the table or the file is only partly shown. */
export function useCsvTable(document: Bytes, path: string, restoreCount: number) {
  const [table, setTable] = useState<CsvDocument | null>(null);
  const [parseError, setParseError] = useState(false);
  const [invalidUtf8, setInvalidUtf8] = useState(false);
  const [parsing, setParsing] = useState(false);
  const canSave = useRef(false);
  const generation = useRef(0);
  const parsedPath = useRef(path);
  useEffect(() => {
    if (!document.bytes) return;
    let active = true;
    generation.current++;
    if (parsedPath.current !== path) { setTable(null); parsedPath.current = path; }
    const delimiter = /\.tsv$/i.test(path) ? '\t' : undefined;
    parseCsv(document.bytes, delimiter)
      .then((parsed) => { if (active) { setTable(parsed); setParsing(false); setParseError(false); setInvalidUtf8(false); canSave.current = !parsed.truncated; } })
      .catch((error: unknown) => { if (active) { setParseError(true); setInvalidUtf8(error instanceof InvalidCsvEncodingError); canSave.current = false; } });
    return () => { active = false; };
    // Parsed on load and after "restore" only: edits go the other way (table -> bytes).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [document.loadRevision, path, restoreCount]);

  /** The saved file as text: what a change takes its line endings from. */
  const saved = document.document?.content;
  const savedText = useMemo(() => new TextDecoder().decode(decodeBase64(saved ?? '')), [saved]);

  const savedLF = useMemo(() => toLF(savedText), [savedText]);
  const encode = (bom: boolean, text: string) => new TextEncoder().encode((bom ? '\ufeff' : '') + text);

  const update = async (next: CsvDocument) => {
    const current = ++generation.current;
    canSave.current = false; setParsing(true); setTable(next);
    try {
      if (!next.truncated) {
        const bytes = await serializeCsv({ ...next, source: savedText });
        if (current === generation.current) { document.changeBytes(bytes); canSave.current = true; }
      }
    } catch { if (current === generation.current) setParseError(true); }
    finally { if (current === generation.current) setParsing(false); }
  };

  const editText = (text: string) => {
    if (!table) return;
    // While typing the text stays with LF: the endings are put back when saved. Typed back to what was saved, it is that.
    const bytes = encode(table.bom, text === savedLF ? savedText : text);
    const current = ++generation.current;
    canSave.current = false; setParsing(true); document.changeBytes(bytes);
    void parseCsv(bytes, table.delimiter)
      .then((value) => { if (current === generation.current) { setTable(value); setParseError(false); canSave.current = !value.truncated; } })
      .catch(() => { if (current === generation.current) setParseError(true); })
      .finally(() => { if (current === generation.current) setParsing(false); });
  };

  /** Gives what is about to be saved the line endings of the saved file. A CR-only file is written as edited. */
  const restoreEndings = () => {
    if (!table || !document.bytes || lineEndingKind(savedText) === 'cr') return;
    document.changeBytes(encode(table.bom, restoreLineEndings(savedText, new TextDecoder().decode(document.bytes)).text));
  };

  return { restoreEndings, table, parseError, invalidUtf8, parsing, canSave, update, editText, savedText };
}
