import { useEffect, useRef, useState } from 'react';
import { transformExcelToFortune } from '@corbe30/fortune-excel';
import { prepareXlsx } from './prepareXlsx';
import type { XlsxLoss } from './xlsxLosses';
import type { SaveSource } from './xlsxSave';
import { toDisplaySheets, type Sheets } from './xlsxSheets';

export interface LoadedXlsx { source: SaveSource; truncated: boolean; losses: XlsxLoss[] }

/** Reads the bytes into sheets the grid can draw. */
export async function loadXlsx(bytes: Uint8Array): Promise<LoadedXlsx> {
  const data = bytes.slice().buffer as ArrayBuffer;
  const prepared = await prepareXlsx(data);
  let imported: Sheets = [];
  await transformExcelToFortune(new File([prepared.data], 'workbook.xlsx'), (value: Sheets) => { imported = value; }, () => {}, { current: null });
  const baseline = toDisplaySheets(imported, prepared.book, prepared.truncated);
  return { source: { data, book: prepared.book, baseline }, truncated: prepared.truncated, losses: prepared.losses };
}

/** The sheets of the document; a new load replaces the result. */
export function useXlsxSheets(bytes: Uint8Array | null, loadRevision: number) {
  const [loaded, setLoaded] = useState<LoadedXlsx | null>(null);
  const [error, setError] = useState<'large' | 'invalid' | null>(null);
  const bytesRef = useRef(bytes);
  bytesRef.current = bytes;
  const ready = bytes !== null;
  useEffect(() => {
    if (!bytesRef.current) return;
    let active = true;
    setLoaded(null); setError(null);
    loadXlsx(bytesRef.current)
      .then((result) => { if (active) setLoaded(result); })
      .catch((reason: unknown) => { if (active) setError(reason instanceof Error && /limit|too many entries/i.test(reason.message) ? 'large' : 'invalid'); });
    return () => { active = false; };
  }, [loadRevision, ready]);
  return { loaded, error };
}
