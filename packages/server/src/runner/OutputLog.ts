import fs from 'fs';
import { readOutputRecords } from '../shared/sessionRunner/outputFile';
import type { HarnessReader } from '../shared/sessionRunner/harness/HarnessEvents';
import type { OutputRecord } from '../shared/sessionRunner/protocol';
import { isEssential, shortened } from './outputRecords';
import { replaceFile } from '../shared/fs/replaceFile';

/** The largest line kept whole. A longer one (a huge tool result) keeps only what the hub records turns from. */
const MAX_RECORD_BYTES = 1024 * 1024;
/** After a compaction, this many more confirmed records are worth another one. */
const WORTH_COMPACTING = 50;

/**
 * The numbered output file. A number is given only to a record that is written, so it never goes back, whatever ends the
 * runner. Over its limit, what the hub has confirmed (`ack`) is dropped; while that is not enough, only the kinds turns are
 * recorded from are written, shortened, after one record that says so. The conversation itself is not lost either way: its
 * source of truth is the harness's own transcript.
 */
export class OutputLog {
  private lastSeq: number;
  private size: number;
  private acked = 0;
  private compactedAck = 0;
  private compactedSize = 0;
  private dropping = false;

  constructor(private readonly file: string, private readonly maxBytes: number, private readonly reader: HarnessReader, from = 0) {
    this.lastSeq = Math.max(readOutputRecords(file, 0).at(-1)?.seq ?? 0, from);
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

  /** Writes a record and returns it with its number; null when it is not kept (nothing is recorded from such a kind). */
  append(source: OutputRecord['source'], data: Record<string, unknown>): OutputRecord | null {
    this.limit();
    if (this.dropping && !isEssential(this.reader, source, data)) return null;
    const record: OutputRecord = { seq: this.lastSeq + 1, source, data };
    let line = JSON.stringify(record);
    if (this.dropping || line.length > MAX_RECORD_BYTES) line = JSON.stringify({ ...record, data: shortened(this.reader, source, data) });
    this.write(line);
    return record;
  }

  private write(line: string): void {
    const text = `\n${line}\n`;
    fs.appendFileSync(this.file, text, { mode: 0o600 });
    this.size += Buffer.byteLength(text);
    this.lastSeq += 1;
  }

  private limit(): void {
    if (this.size > this.maxBytes && this.canReclaim()) this.compact();
    const over = this.size > this.maxBytes;
    if (over && !this.dropping) this.write(JSON.stringify({ seq: this.lastSeq + 1, source: 'runner', data: { type: 'output_limit' } }));
    this.dropping = over;
  }

  /** Rewriting the whole file is only done when enough was confirmed since the last time. */
  private canReclaim(): boolean {
    const confirmed = this.acked - this.compactedAck;
    return confirmed >= WORTH_COMPACTING || (confirmed > 0 && this.size - this.compactedSize >= this.maxBytes / 4);
  }

  private compact(): void {
    // The last record stays even when confirmed: a later runner numbers on from it.
    const from = Math.min(this.acked, this.lastSeq - 1);
    const kept = readOutputRecords(this.file, from).map((r) => `${JSON.stringify(r)}\n`).join('');
    const beside = `${this.file}.tmp`;
    fs.writeFileSync(beside, kept, { mode: 0o600 });
    replaceFile(beside, this.file);
    this.size = Buffer.byteLength(kept);
    this.compactedAck = this.acked;
    this.compactedSize = this.size;
  }
}
