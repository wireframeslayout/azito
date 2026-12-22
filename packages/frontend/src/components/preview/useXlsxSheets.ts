import { useEffect, useRef, useState } from 'react';
import { transformExcelToFortune } from '@corbe30/fortune-excel';
import { prepareXlsx } from './prepareXlsx';
import { toDisplaySheets, type Sheets } from './xlsxSheets';

export interface LoadedXlsx { sheets: Sheets; truncated: boolean; losses: string[]; uncomputed: boolean; revision: number }

/** Reads the bytes into sheets the grid can draw; a new load replaces the result. */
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
    void (async () => {
      const prepared = await prepareXlsx(bytesRef.current!.slice().buffer as ArrayBuffer);
      if (!active) return;
      await transformExcelToFortune(new File([prepared.data], 'workbook.xlsx'), (value: Sheets) => {
        if (!active) return;
        const { sheets, uncomputed } = toDisplaySheets(value, prepared.values);
        setLoaded({ sheets, uncomputed, truncated: prepared.truncated, losses: prepared.losses, revision: loadRevision });
      }, () => {}, { current: null });
    })().catch((reason: unknown) => { if (active) setError(reason instanceof Error && /limit|too many entries/i.test(reason.message) ? 'large' : 'invalid'); });
    return () => { active = false; };
  }, [loadRevision, ready]);
  return { loaded, error };
}
