import fs from 'fs';
import { parseObject } from './ndjson';
import type { OutputRecord } from './protocol';

/** The records of an output file after `afterSeq`, in order. A line cut short by a crash is not a record. */
export function readOutputRecords(file: string, afterSeq: number): OutputRecord[] {
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    return [];
  }
  const records: OutputRecord[] = [];
  for (const line of text.split('\n')) {
    const value = parseObject(line);
    if (!value || typeof value.seq !== 'number' || value.seq <= afterSeq) continue;
    records.push(value as unknown as OutputRecord);
  }
  return records;
}
