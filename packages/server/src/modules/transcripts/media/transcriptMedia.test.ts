// Pictures and files of a conversation, as the readers tell them: what becomes a media block, and what can be read back.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClaudeTranscriptSource } from '../sources/ClaudeTranscriptSource';
import { CodexTranscriptSource } from '../sources/CodexTranscriptSource';
import type { TranscriptBlock } from '../sources/TranscriptSource';
import { readAttachment } from './attachmentMedia';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);
const BASE64 = PNG.toString('base64');
const SESSION = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

let home: string;
let projects: string;
let reader: ClaudeTranscriptSource;

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'transcript-media-')));
  projects = path.join(home, '.claude', 'projects');
  fs.mkdirSync(path.join(projects, 'p'), { recursive: true });
  reader = new ClaudeTranscriptSource(projects, { homeDir: home });
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

function attach(name: string, content: Buffer | string = PNG, folder = 'g2-s1'): string {
  const dir = path.join(home, '.azito', 'attachments', folder);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `1700000000000_0123abcd_${name}`);
  fs.writeFileSync(file, content);
  return file;
}

function record(content: unknown, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ type: 'user', uuid: randomUUID(), timestamp: '2026-01-01T00:00:00Z', message: { role: 'user', content }, ...extra });
}

function write(lines: string[], id = SESSION): void {
  fs.writeFileSync(path.join(projects, 'p', `${id}.jsonl`), lines.map((line) => `${line}\n`).join(''));
}

const read = (folders: string[] | undefined = ['g2-s1']) => reader.readSession(SESSION, undefined, undefined, folders)!.entries;
const media = (blocks: TranscriptBlock[]) => blocks.filter((block) => block.kind === 'media');

describe('attached paths', () => {
  it('become media of the message, and leave its text', () => {
    const file = attach('shot.png');
    write([record(`look ${file}`)]);
    const [entry] = read();
    expect(entry.type).toBe('user');
    expect(entry.blocks).toEqual([
      { kind: 'text', text: 'look' },
      { kind: 'media', mediaId: 'att:g2-s1/1700000000000_0123abcd_shot.png', name: 'shot.png', mediaType: 'image/png', size: PNG.length, state: 'ready', path: file },
    ]);
    expect(readAttachment((entry.blocks[1] as { mediaId: string }).mediaId, ['g2-s1'], home)).toEqual(PNG);
  });

  it('stay as text when no folder is given, and nothing is looked at', () => {
    const file = attach('shot.png');
    write([record(`look ${file}`), record('a message without any')]);
    const lstat = vi.spyOn(fs, 'lstatSync');
    expect(reader.readSession(SESSION)!.entries[0].blocks).toEqual([{ kind: 'text', text: `look ${file}` }]);
    write([record('a message without any')]);
    read();
    expect(lstat).not.toHaveBeenCalled();
  });

  it('are not read from another conversation, outside the folders, or through a link', () => {
    const other = attach('other.png', PNG, 'g2-s2');
    const secret = path.join(home, 'secret.png');
    fs.writeFileSync(secret, PNG);
    const link = path.join(path.dirname(attach('real.png')), '1700000000000_0123abcd_link.png');
    fs.symlinkSync(secret, link);
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'outside-'));
    fs.writeFileSync(path.join(outside, '1700000000000_0123abcd_a.png'), PNG);
    fs.symlinkSync(outside, path.join(home, '.azito', 'attachments', 'g2-s3'));
    const linkedFolder = path.join(home, '.azito', 'attachments', 'g2-s3', '1700000000000_0123abcd_a.png');
    const elsewhere = `/elsewhere/.azito/attachments/g2-s1/1700000000000_0123abcd_real.png`;

    for (const written of [other, link, linkedFolder, elsewhere]) {
      write([record(`see ${written}`)]);
      expect(read(['g2-s1', 'g2-s3'])[0].blocks).toEqual([{ kind: 'text', text: `see ${written}` }]);
    }
    expect(readAttachment('att:g2-s2/1700000000000_0123abcd_other.png', ['g2-s1'], home)).toBeNull();
    expect(readAttachment('att:g2-s1/1700000000000_0123abcd_link.png', ['g2-s1'], home)).toBeNull();
    expect(readAttachment('att:g2-s3/1700000000000_0123abcd_a.png', ['g2-s3'], home)).toBeNull();
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it('leave a name no file could have as text, and go on reading', () => {
    attach('a.png');
    const dir = path.join(home, '.azito', 'attachments', 'g2-s1');
    for (const name of [`${'n'.repeat(400)}.png`, 'a\u0000b.png']) {
      const written = `see ${path.join(dir, `1700000000000_0123abcd_${name}`)}`;
      write([record(written)]);
      expect(read()[0].blocks).toEqual([{ kind: 'text', text: written }]);
    }
  });

  // Permissions and loops of links are made as they are on POSIX; a run as root reads anything.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('keep what one file does to that file: no permission, a loop of links', () => {
    const fine = attach('fine.png');
    const locked = attach('locked.png');
    fs.chmodSync(locked, 0o000);
    const loop = path.join(home, '.azito', 'attachments', 'g2-s2');
    fs.symlinkSync(loop, loop);
    write([record(`see ${locked} ${path.join(loop, '1700000000000_0123abcd_loop.png')} ${fine}`), record('after')]);
    const entries = read(['g2-s1', 'g2-s2']);
    expect(entries.map((entry) => entry.blocks[0])).toMatchObject([{ kind: 'text', text: 'see' }, { kind: 'text', text: 'after' }]);
    expect(media(entries[0].blocks)).toMatchObject([
      { name: 'locked.png', state: 'unreadable', size: null }, { name: 'loop.png', state: 'unreadable' }, { name: 'fine.png', state: 'ready' },
    ]);
    fs.chmodSync(locked, 0o600);
  });

  it('say that a file is gone when it goes while it is looked at', () => {
    const file = attach('going.png');
    write([record(`see ${file}`)]);
    const lstat = fs.lstatSync;
    vi.spyOn(fs, 'lstatSync').mockImplementation(((target: fs.PathLike, options?: fs.StatSyncOptions) => {
      const stat = lstat(target, options);
      if (target === file) fs.unlinkSync(file);
      return stat;
    }) as typeof fs.lstatSync);
    expect(media(read()[0].blocks)).toMatchObject([{ state: 'expired' }]);
  });

  it('are not given out when another file stands under the name by the time it is opened', () => {
    const file = attach('swapped.png');
    const lstat = fs.lstatSync;
    vi.spyOn(fs, 'lstatSync').mockImplementation(((target: fs.PathLike, options?: fs.StatSyncOptions) => {
      const stat = lstat(target, options);
      if (target === file) {
        const other = path.join(home, 'other');
        fs.writeFileSync(other, 'secret');
        fs.renameSync(other, file);
      }
      return stat;
    }) as typeof fs.lstatSync);
    expect(readAttachment('att:g2-s1/1700000000000_0123abcd_swapped.png', ['g2-s1'], home)).toBeNull();
  });

  it('say that a file is gone', () => {
    const file = attach('old.png');
    write([record(`see ${file}`)]);
    fs.rmSync(file);
    expect(media(read()[0].blocks)).toEqual([expect.objectContaining({ state: 'expired', size: null, mediaType: 'image/png' })]);
  });

  it('go by the content, not the name: SVG, HTML and a false extension are only to be saved', () => {
    const files = [attach('a.svg', '<svg/>'), attach('b.html', '<html>'), attach('c.png', '<svg onload="x()"/>'), attach('d.pdf', '%PDF-1.7')];
    write([record(files.join(' '))]);
    expect(media(read()[0].blocks).map((block) => [(block as { name: string }).name, (block as { state: string }).state, (block as { mediaType: string }).mediaType])).toEqual([
      ['a.svg', 'unsupported', 'image/svg+xml'], ['b.html', 'unsupported', 'application/octet-stream'],
      ['c.png', 'unsupported', 'image/png'], ['d.pdf', 'ready', 'application/pdf'],
    ]);
  });
});

describe('images of records', () => {
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: BASE64 } };

  it('are told without their bytes, and read back by their ID', () => {
    write([
      record('first'),
      record([{ type: 'text', text: 'see' }, image]),
      record([{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'text', text: 'read' }, image] }]),
    ]);
    const entries = read([]);
    expect(JSON.stringify(entries)).not.toContain(BASE64);
    expect(entries.map((entry) => entry.type)).toEqual(['user', 'user', 'tool']);
    expect(entries[2].blocks[0]).toMatchObject({ kind: 'tool_result', text: 'read' });
    for (const block of entries.flatMap((entry) => media(entry.blocks))) {
      expect(block).toMatchObject({ mediaType: 'image/png', size: PNG.length, state: 'ready' });
      expect(reader.readImage((block as { mediaId: string }).mediaId)).toEqual(PNG);
    }
    expect(entries.flatMap((entry) => media(entry.blocks))).toHaveLength(2);
  });

  it('of a message that is nothing but an image is still the user\'s', () => {
    write([record([image])]);
    expect(read()[0].type).toBe('user');
  });

  it('are not read for an ID that does not name one exactly', () => {
    write([record('first'), record([image])]);
    write([record([image])], OTHER);
    const [, entry] = read([]);
    const mediaId = (media(entry.blocks)[0] as { mediaId: string }).mediaId;
    const [prefix, conversation, subagent, offset, key, position] = mediaId.split(':');
    const id = (changed: Partial<Record<'conversation' | 'subagent' | 'offset' | 'key' | 'position', string>>) => {
      const p = { conversation, subagent, offset, key, position, ...changed };
      return [prefix, p.conversation, p.subagent, p.offset, p.key, p.position].join(':');
    };
    expect(reader.readImage(id({}))).toEqual(PNG);
    for (const bad of [
      id({ offset: '999999' }), id({ offset: String(Number(offset) + 1) }), id({ offset: '0' }), id({ key: 'other' }),
      id({ position: '5' }), id({ position: '0.0' }), id({ conversation: OTHER }), id({ conversation: '../x' }),
      id({ subagent: 'abc' }), id({ subagent: '../../etc' }), id({ offset: '-1' }), 'img:x', 'att:g2-s1/../../secret',
    ]) {
      expect(reader.readImage(bad), bad).toBeNull();
    }
  });

  it('of a subagent are read from that subagent\'s own file', () => {
    write([record('parent')]);
    const dir = path.join(projects, 'p', SESSION, 'subagents');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'agent-a1.jsonl'), `${record([image], { isSidechain: true })}\n`);
    const [entry] = reader.readSubagent(SESSION, 'a1')!.entries;
    const mediaId = (media(entry.blocks)[0] as { mediaId: string }).mediaId;
    expect(mediaId).toContain(':a1:');
    expect(reader.readImage(mediaId)).toEqual(PNG);
    // Not as a subagent of another conversation.
    write([record('another')], OTHER);
    expect(reader.readImage(mediaId.replace(SESSION, OTHER))).toBeNull();
  });

  it('of Codex are told and read back too', () => {
    const sessions = path.join(home, 'codex-sessions');
    const day = path.join(sessions, '2026', '01', '01');
    fs.mkdirSync(day, { recursive: true });
    const url = `data:image/png;base64,${BASE64}`;
    const item = (payload: unknown) => JSON.stringify({ type: 'response_item', timestamp: '2026-01-01T00:00:00Z', payload });
    fs.writeFileSync(path.join(day, `rollout-2026-01-01T00-00-00-${SESSION}.jsonl`), `${[
      item({ type: 'message', role: 'user', content: [{ type: 'input_image', image_url: url }] }),
      item({ type: 'function_call_output', call_id: 'call_1', output: [{ type: 'input_image', image_url: url }] }),
    ].join('\n')}\n`);
    const codex = new CodexTranscriptSource(sessions, { homeDir: home });
    const entries = codex.readSession(SESSION)!.entries;
    expect(JSON.stringify(entries)).not.toContain(BASE64);
    const blocks = entries.flatMap((entry) => media(entry.blocks));
    expect(blocks).toHaveLength(2);
    for (const block of blocks) expect(codex.readImage((block as { mediaId: string }).mediaId)).toEqual(PNG);
  });
});
