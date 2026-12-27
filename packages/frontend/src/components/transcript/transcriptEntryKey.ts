import type { TranscriptEntry } from './transcriptTypes';

/**
 * The stable ID of one recorded entry, as used to tell entries apart across reads and across a feed that is made again.
 * A record's own `uuid` is that ID. Codex records get one on the hub side (`CodexTranscriptSource`) from the starting
 * byte offset of their line, so the same record has the same ID in an initial, incremental and older-page read; a record
 * without one comes from a harness that does not write it, and for those the kind, time, command and blocks are the key.
 */
export function transcriptEntryKey(entry: TranscriptEntry): string {
  if (entry.uuid) return `uuid:${entry.uuid}`;
  const interaction = entry.interaction ? JSON.stringify(entry.interaction) : '';
  return `fallback:${entry.type}:${entry.timestamp ?? ''}:${entry.commandName ?? ''}:${JSON.stringify(entry.blocks)}:${interaction}`;
}
