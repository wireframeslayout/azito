import { describe, expect, it, vi } from 'vitest';
import { CopyObjectCommand, DeleteObjectsCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { STAT_OBJECT_LIMIT, StorageOperations, validateStoragePath } from './storageOperations';

const bucket = 'bucket';

describe('storage operations', () => {
  it('rejects paths that escape the project and malformed folders', () => {
    for (const path of ['../x', '/x', 'x//y', 'x\\y', 'x/./y', 'x\u0000y']) expect(() => validateStoragePath(path, false)).toThrow();
    expect(() => validateStoragePath('', true)).toThrow();
    expect(validateStoragePath('', true, true)).toBe('');
  });
  it('lists display metadata and pages statistics', async () => {
    const send = vi.fn(async (command: unknown) => {
      if (command instanceof HeadObjectCommand) return { Metadata: { 'display-name': encodeURIComponent('日本語.txt') }, ContentType: 'text/plain' };
      if (command instanceof ListObjectsV2Command && command.input.Delimiter) return {
        CommonPrefixes: [{ Prefix: 'projects/1/a/folder/' }],
        Contents: [{ Key: 'projects/1/a/123_file', Size: 5, ETag: 'etag', LastModified: new Date('2024-01-01T00:00:00Z') }], NextContinuationToken: 'next',
      };
      if (command instanceof ListObjectsV2Command && !command.input.ContinuationToken) return { Contents: [{ Key: 'projects/1/a/x', Size: 5 }], IsTruncated: true, NextContinuationToken: 'next' };
      return { Contents: [{ Key: 'projects/1/a/y', Size: 7 }] };
    });
    const ops = new StorageOperations({ send } as unknown as S3Client, bucket, 1);
    expect(await ops.listPage('a/', 200)).toEqual({ prefix: 'a/', folders: [{ name: 'folder', prefix: 'a/folder/' }], files: [{ key: 'projects/1/a/123_file', displayName: '日本語.txt', size: 5, lastModified: '2024-01-01T00:00:00.000Z', etag: 'etag' }], nextCursor: 'next' });
    expect(await ops.statPrefix('a/')).toEqual({ count: 2, totalSize: 12, truncated: false });
    await ops.renameFile('a/123_file', '変更.txt');
    const copy = send.mock.calls.map(([command]) => command).find((command) => command instanceof CopyObjectCommand) as CopyObjectCommand;
    expect(copy.input.Metadata?.['display-name']).toBe(encodeURIComponent('変更.txt'));
    expect(copy.input.ContentType).toBe('text/plain');
  });
  it('stops counting at the limit and says the result is truncated', async () => {
    const page = Array.from({ length: 1000 }, (_, i) => ({ Key: `projects/1/${i}`, Size: 1 }));
    const send = vi.fn(async () => ({ Contents: page, IsTruncated: true, NextContinuationToken: 'more' }));
    const ops = new StorageOperations({ send } as unknown as S3Client, bucket, 1);
    expect(await ops.statPrefix('')).toEqual({ count: STAT_OBJECT_LIMIT, totalSize: STAT_OBJECT_LIMIT, truncated: true });
    expect(send).toHaveBeenCalledTimes(STAT_OBJECT_LIMIT / 1000);
  });
  it('is not truncated when the last page ends exactly at the limit, and leaves folder markers out', async () => {
    let calls = 0;
    const send = vi.fn(async () => {
      const last = ++calls === STAT_OBJECT_LIMIT / 1000;
      return { Contents: Array.from({ length: 1000 }, (_, i) => ({ Key: `projects/1/${i}${i === 0 ? '/' : ''}`, Size: 1 })), IsTruncated: !last, NextContinuationToken: last ? undefined : 'more' };
    });
    const ops = new StorageOperations({ send } as unknown as S3Client, bucket, 1);
    expect(await ops.statPrefix('')).toEqual({ count: STAT_OBJECT_LIMIT - 10, totalSize: STAT_OBJECT_LIMIT - 10, truncated: false });
  });
  it('returns a client error for a rejected cursor', async () => {
    const send = vi.fn(async () => { throw Object.assign(new Error('bad cursor'), { $metadata: { httpStatusCode: 400 } }); });
    const ops = new StorageOperations({ send } as unknown as S3Client, bucket, 1);
    await expect(ops.listPage('', 200, 'bad')).rejects.toMatchObject({ status: 400, code: 'invalid_cursor' });
  });
  it('starts another head as soon as a worker becomes free', async () => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const seen: string[] = [];
    const send = vi.fn(async (command: unknown) => {
      if (command instanceof ListObjectsV2Command) return { Contents: Array.from({ length: 11 }, (_, i) => ({ Key: `projects/1/${i}` })) };
      if (command instanceof HeadObjectCommand) { seen.push(command.input.Key!); if (command.input.Key === 'projects/1/0') await blocked; return {}; }
      throw new Error('unexpected command');
    });
    const ops = new StorageOperations({ send } as unknown as S3Client, bucket, 1);
    const result = ops.listPage('', 200);
    try {
      await vi.waitFor(() => expect(seen).toContain('projects/1/10'));
    } finally { release(); }
    expect((await result).files).toHaveLength(11);
  });
  it('skips objects deleted while a page is listed', async () => {
    const send = vi.fn(async (command: unknown) => {
      if (command instanceof HeadObjectCommand) throw Object.assign(new Error('missing'), { name: 'NotFound' });
      return { Contents: [{ Key: 'projects/1/gone', Size: 1 }] };
    });
    const ops = new StorageOperations({ send } as unknown as S3Client, bucket, 1);
    expect((await ops.listPage('', 200)).files).toEqual([]);
  });
  it('reports sources left behind after a completed copy as a partial failure', async () => {
    const send = vi.fn(async (command: unknown) => {
      if (command instanceof ListObjectsV2Command) return command.input.Prefix === 'projects/1/source/' ? { Contents: [{ Key: 'projects/1/source/a' }] } : {};
      if (command instanceof HeadObjectCommand) throw Object.assign(new Error('missing'), { name: 'NotFound' });
      if (command instanceof DeleteObjectsCommand) return { Errors: [{ Key: 'projects/1/source/a' }] };
      return {};
    });
    const ops = new StorageOperations({ send } as unknown as S3Client, bucket, 1);
    await expect(ops.moveObjects(['source/'], 'target/')).rejects.toMatchObject({ status: 502, code: 'partial_failure' });
  });
  it('copies every object before deleting sources', async () => {
    const commands: unknown[] = [];
    const send = vi.fn(async (command: unknown) => {
      commands.push(command);
      if (command instanceof ListObjectsV2Command) return command.input.Prefix === 'projects/1/source/' ? { Contents: [{ Key: 'projects/1/source/a' }, { Key: 'projects/1/source/b' }] } : {};
      if (command instanceof HeadObjectCommand) throw Object.assign(new Error('missing'), { name: 'NotFound' });
      return {};
    });
    const ops = new StorageOperations({ send } as unknown as S3Client, bucket, 1);
    await ops.moveObjects(['source/'], 'target/');
    expect(commands.filter((c) => c instanceof CopyObjectCommand)).toHaveLength(2);
    expect(commands.at(-1)).toBeInstanceOf(DeleteObjectsCommand);
  });
  it('cleans copied destinations when a copy fails', async () => {
    let copies = 0;
    const send = vi.fn(async (command: unknown) => {
      if (command instanceof ListObjectsV2Command) return command.input.Prefix === 'projects/1/source/' ? { Contents: [{ Key: 'projects/1/source/a' }, { Key: 'projects/1/source/b' }] } : {};
      if (command instanceof HeadObjectCommand) throw Object.assign(new Error('missing'), { name: 'NotFound' });
      if (command instanceof CopyObjectCommand && ++copies === 2) throw new Error('copy failed');
      return {};
    });
    const ops = new StorageOperations({ send } as unknown as S3Client, bucket, 1);
    await expect(ops.moveObjects(['source/'], 'target/')).rejects.toThrow('copy failed');
    const deletion = send.mock.calls.map(([command]) => command).find((command) => command instanceof DeleteObjectsCommand) as DeleteObjectsCommand;
    expect(deletion.input.Delete?.Objects).toEqual([{ Key: 'projects/1/target/source/a' }]);
  });
  it('stops scanning a move as soon as the selection exceeds 1000 objects', async () => {
    const listed: string[] = [];
    const send = vi.fn(async (command: unknown) => {
      if (command instanceof ListObjectsV2Command) {
        const prefix = command.input.Prefix!;
        if (command.input.MaxKeys === 1 || command.input.Delimiter) return { Contents: [] };
        listed.push(prefix);
        return { Contents: Array.from({ length: 600 }, (_, n) => ({ Key: `${prefix}${n}` })) };
      }
      if (command instanceof HeadObjectCommand) throw Object.assign(new Error('missing'), { name: 'NotFound' });
      throw new Error(`unexpected ${String(command)}`);
    });
    const ops = new StorageOperations({ send } as unknown as S3Client, bucket, 1);
    await expect(ops.moveObjects(['a/', 'b/', 'c/'], 'dest/')).rejects.toMatchObject({ status: 413, code: 'folder_too_large' });
    expect(listed).toEqual(['projects/1/a/', 'projects/1/b/']);
  });

  // SeaweedFS as measured: a marker is listed in Contents or not (`listsMarkers`), can never be copied, and stays, though
  // reported as deleted, while its folder still holds something.
  function seaweedFake(markers: string[], files: string[], listsMarkers = false) {
    const store = new Set([...markers, ...files]);
    const send = vi.fn(async (command: unknown) => {
      if (command instanceof ListObjectsV2Command) {
        const { Prefix = '', Delimiter } = command.input;
        const under = [...store].filter((k) => k.startsWith(Prefix) && (listsMarkers || k !== Prefix));
        if (!Delimiter) return { Contents: under.filter((k) => listsMarkers || !k.endsWith('/')).map((Key) => ({ Key })) };
        const direct = under.filter((k) => !k.slice(Prefix.length).includes('/')).filter((k) => listsMarkers || !k.endsWith('/'));
        const dirs = new Set(under.map((k) => k.slice(Prefix.length)).filter((r) => r.includes('/')).map((r) => Prefix + r.split('/')[0] + '/'));
        return { Contents: direct.map((Key) => ({ Key })), CommonPrefixes: [...dirs].map((Prefix) => ({ Prefix })) };
      }
      if (command instanceof HeadObjectCommand) { if (store.has(command.input.Key!)) return {}; throw Object.assign(new Error('missing'), { name: 'NotFound' }); }
      if (command instanceof PutObjectCommand) { store.add(command.input.Key!); return {}; }
      if (command instanceof CopyObjectCommand) {
        const src = decodeURIComponent(command.input.CopySource!.replace(/^\/bucket\//, '').split('/').map(decodeURIComponent).join('/'));
        if (!store.has(src) || src.endsWith('/')) throw Object.assign(new Error('nosuchkey'), { name: 'NoSuchKey' });
        store.add(command.input.Key!); return {};
      }
      if (command instanceof DeleteObjectsCommand) { for (const { Key } of command.input.Delete!.Objects!) if (![...store].some((k) => k !== Key && Key!.endsWith('/') && k.startsWith(Key!))) store.delete(Key!); return {}; }
      throw new Error('unexpected command');
    });
    return { store, ops: new StorageOperations({ send } as unknown as S3Client, bucket, 1) };
  }
  it.each([false, true])('deletes folder markers that the store does not list (markers listed: %s)', async (listsMarkers) => {
    const { store, ops } = seaweedFake(['projects/1/archive/', 'projects/1/archive/sub/', 'projects/1/archive/empty/'], ['projects/1/archive/sub/f'], listsMarkers);
    await ops.deletePaths(['archive/']);
    expect([...store]).toEqual([]);
  });
  it.each([false, true])('moves and renames folders including unlisted markers (markers listed: %s)', async (listsMarkers) => {
    const { store, ops } = seaweedFake(['projects/1/a/', 'projects/1/a/empty/'], ['projects/1/a/f'], listsMarkers);
    await ops.moveObjects(['a/'], 'dest/');
    expect([...store].sort()).toEqual(['projects/1/dest/a/', 'projects/1/dest/a/empty/', 'projects/1/dest/a/f']);
    await ops.renameFolder('dest/a/', 'b');
    expect([...store].sort()).toEqual(['projects/1/dest/b/', 'projects/1/dest/b/empty/', 'projects/1/dest/b/f']);
  });
  it.each([false, true])('moves an empty folder whose marker is not listed (markers listed: %s)', async (listsMarkers) => {
    const { store, ops } = seaweedFake(['projects/1/a/'], [], listsMarkers);
    await ops.moveObjects(['a/'], 'dest/');
    expect([...store]).toEqual(['projects/1/dest/a/']);
  });
  function markerStore(head: object, copyFails: boolean) {
    const send = vi.fn(async (command: unknown) => {
      if (command instanceof HeadObjectCommand) { if (command.input.Key === 'projects/1/a/') return head; throw Object.assign(new Error('missing'), { name: 'NotFound' }); }
      if (command instanceof ListObjectsV2Command) return { Contents: command.input.Prefix === 'projects/1/a/' ? [{ Key: 'projects/1/a/' }] : [] };
      if (command instanceof CopyObjectCommand && copyFails) throw Object.assign(new Error('nosuchkey'), { name: 'NoSuchKey' });
      return {};
    });
    const sent = <T>(type: abstract new (...args: never[]) => T) => send.mock.calls.map(([command]) => command).filter((command): command is T => command instanceof type);
    return { sent, ops: new StorageOperations({ send } as unknown as S3Client, bucket, 1) };
  }
  it('copies a marker where the store can, so that its attributes stay', async () => {
    const { sent, ops } = markerStore({ ContentLength: 0 }, false);
    await ops.moveObjects(['a/'], 'dest/');
    expect(sent(CopyObjectCommand)).toHaveLength(1);
    expect(sent(PutObjectCommand)).toHaveLength(0);
  });
  it('gives a marker made anew the type and metadata of the old one', async () => {
    const { sent, ops } = markerStore({ ContentLength: 0, ContentType: 'application/x-directory', Metadata: { owner: 'x' } }, true);
    await ops.moveObjects(['a/'], 'dest/');
    expect(sent(PutObjectCommand)[0].input).toMatchObject({ Key: 'projects/1/dest/a/', ContentType: 'application/x-directory', Metadata: { owner: 'x' } });
  });
  it('fails, and deletes nothing, rather than emptying a marker that holds data', async () => {
    const { sent, ops } = markerStore({ ContentLength: 3 }, true);
    await expect(ops.moveObjects(['a/'], 'dest/')).rejects.toMatchObject({ name: 'NoSuchKey' });
    expect(sent(PutObjectCommand)).toHaveLength(0);
    expect(sent(DeleteObjectsCommand)).toHaveLength(0);
  });
  it('reports a failed marker deletion as a partial failure', async () => {
    const send = vi.fn(async (command: unknown) => command instanceof DeleteObjectsCommand ? { Errors: [{ Key: 'projects/1/a/' }] } : {});
    const ops = new StorageOperations({ send } as unknown as S3Client, bucket, 1);
    await expect(ops.deletePaths(['a/'])).rejects.toMatchObject({ status: 502, code: 'partial_failure' });
  });
});
