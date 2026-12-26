import fs from 'fs';
import { readLedger, type LedgerPhase } from '../shared/sessionRunner/ledgerFile';

export class CommandLedger {
  private readonly phases: Map<string, LedgerPhase>;

  constructor(private readonly file: string) {
    this.phases = readLedger(file);
  }

  phase(id: string): LedgerPhase {
    return this.phases.get(id) ?? 'none';
  }

  record(id: string, phase: 'accepted' | 'delivered'): void {
    const fd = fs.openSync(this.file, 'a', 0o600);
    try {
      // The leading newline ends a line that a crash cut short.
      fs.writeSync(fd, `\n${JSON.stringify({ id, phase })}\n`);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    this.phases.set(id, phase);
  }
}
