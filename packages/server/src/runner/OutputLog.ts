import fs from 'fs';
import { readOutputRecords } from '../shared/sessionRunner/outputFile';
import type { OutputRecord } from '../shared/sessionRunner/protocol';

/** The largest line kept whole. A longer one (a huge tool result) keeps its kind and IDs only. */
const MAX_RECORD_BYTES = 1024 * 1024;

/** Kinds the hub records turns from. They are kept even when the file is at its limit. */
function isEssential(record: OutputRecord): boolean {
  const { type, subtype } = record.data;
  if (record.source === 'runner') return true;
  return type === 'command_lifecycle' || type === 'result' || type === 'control_request' || type === 'control_response'
    || (type === 'system' && subtype === 'init');
}

function shortened(record: OutputRecord): OutputRecord {
  const { type, subtype, uuid, request_id: requestId, command_uuid: commandId, state } = record.data;
  return { ...record, data: { type, subtype, uuid, request_id: requestId, command_uuid: commandId, state, truncated: true } };
}

/**
 * The numbered output file. When it grows past its limit, what the hub has confirmed (`ack`) is dropped; if it is still
 * too large, only the essential kinds are written from then on, with one record that says so. The conversation itself is
 * not lost either way: its source of truth is the harness's own transcript.
 */
export class OutputLog {
  private lastSeq: number;
  private size: number;
  private acked = 0;
  private dropping = false;

  constructor(private readonly file: string, private readonly maxBytes: number) {
    this.lastSeq = readOutputRecords(file, 0).at(-1)?.seq ?? 0;
    this.size = fs.existsSync(file) ? fs.statSync(file).size : 0;
  }

  get seq(): number {
    return this.lastSeq;
  }

  after(seq: number): OutputRecord[] {
    return readOutputRecords(this.file, seq);
  }

  ack(seq: number): void {
    this.acked = Math.max(this.acked, seq);
  }

  /** Writes a record and returns it with its number; a record that is not kept is still returned, for the live hub. */
  append(source: OutputRecord['source'], data: Record<string, unknown>): OutputRecord {
    // Before the number is taken: compacting may write a record of its own, and the numbers follow the order in the file.
    if (this.size > this.maxBytes) this.compact();
    const record: OutputRecord = { seq: ++this.lastSeq, source, data };
    if (this.dropping && !isEssential(record)) return record;
    let line = JSON.stringify(record);
    if (line.length > MAX_RECORD_BYTES) line = JSON.stringify(shortened(record));
    this.write(line);
    return record;
  }

  private write(line: string): void {
    const text = `\n${line}\n`;
    fs.appendFileSync(this.file, text, { mode: 0o600 });
    this.size += Buffer.byteLength(text);
  }

  private compact(): void {
    // The last record stays even when confirmed: a later runner numbers on from it.
    const from = Math.min(this.acked, (readOutputRecords(this.file, 0).at(-1)?.seq ?? 0) - 1);
    const kept = readOutputRecords(this.file, from).map((r) => `${JSON.stringify(r)}\n`).join('');
    const beside = `${this.file}.tmp`;
    fs.writeFileSync(beside, kept, { mode: 0o600 });
    fs.renameSync(beside, this.file);
    this.size = Buffer.byteLength(kept);
    if (this.size <= this.maxBytes || this.dropping) return;
    this.dropping = true;
    this.write(JSON.stringify({ seq: ++this.lastSeq, source: 'runner', data: { type: 'output_limit' } }));
  }
}
