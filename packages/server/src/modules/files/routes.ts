import { classifyStorageError } from './storage/storageErrors';
import { registerStorageOperationRoutes } from './storage/storageOperationRoutes';
import { validateStoragePath } from './storage/storageOperations';
import type { StorageStatusService } from './storage/StorageStatusService';
import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import { STORAGE_UPLOAD_LIMIT_MAX_MB, UPLOAD_LIMIT_MIN_MB } from '@azito/shared';
import { removeAbandonedStorageUploads, withStorageUpload } from './storage/receiveStorageUpload';
import type { IProjectRepository } from '../projects/Project';
import type { IStorageSettingsRepository } from './SqliteStorageSettingsRepository';
import type { MinioStorageClient } from './storage/MinioStorageClient';
import type { IServerRepository } from '../servers/Server';
import type { IProjectServerRepository } from '../projects/ProjectServer';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import { FileBrowseService, FileBrowseError } from './FileBrowseService';
import type { RouteAuthRequirement } from '../../shared/auth/routeAuth';
import { SEARCH_DEFAULT_EXCLUDES, type FileSearchService } from './FileSearchService';
import { assertDirectoryContained, assertNewPathContained } from '../git/PathContainment';
import { isHostPathContained, isSameHostPath, pathApiFor } from '../../shared/os/hostPath';
import { MAX_SEARCH_GLOBS, MAX_SEARCH_GLOB_LENGTH } from '../../shared/fs/fileOpsWire';
import { isGitDirectoryName } from '../git/gitPath';
import { isBase64 } from './validateBase64';
import { attachmentDisposition } from './attachmentDisposition';
import { sanitizeFileName } from '../../shared/fs/sanitizeFileName';

export interface StorageRouteOptions {
  projectRepo: IProjectRepository;
  storageSettingsRepo: IStorageSettingsRepository;
  storageClient: MinioStorageClient;
  storageStatusService: StorageStatusService;
  /**
   * Issue #28 Phase E requirement 5: scopes `POST /api/projects/:id/storage/
   * upload` (the route `browser-ops` uses to save screenshots/assets) to a
   * task principal's OWN project. Built in app/buildServer.ts, not here —
   * see that requirement's own doc comment for why (cross-module lookup).
   * Only the upload route is scoped; list/delete stay operator-only by
   * omission, same as before this fix (browser-ops never calls them).
   */
  uploadAuth?: RouteAuthRequirement;
}

const storageMaxFileSize = z.number().int().min(UPLOAD_LIMIT_MIN_MB * 1024 * 1024).max(STORAGE_UPLOAD_LIMIT_MAX_MB * 1024 * 1024).optional();

const storageRoutes: FastifyPluginCallback<StorageRouteOptions> = (fastify, opts, done) => {
  const { projectRepo, storageSettingsRepo, storageClient } = opts;

  registerStorageOperationRoutes(fastify, opts);
  fastify.get<{ Params: { id: string } }>('/api/projects/:id/storage/status', async (request, reply) => {
    const id = Number(request.params.id);
    if (!Number.isSafeInteger(id) || !projectRepo.findById(id)) return reply.status(404).send({ error: 'Project not found' });
    return opts.storageStatusService.getStatus();
  });

  fastify.post<{ Params: { id: string } }>('/api/projects/:id/storage/bucket', async (request, reply) => {
    const id = Number(request.params.id);
    if (!Number.isSafeInteger(id) || !projectRepo.findById(id)) return reply.status(404).send({ error: 'Project not found' });
    try { await opts.storageStatusService.createBucket(); return { ok: true }; }
    catch (error) { return reply.status(502).send(classifyStorageError(error)); }
  });

  removeAbandonedStorageUploads().catch((err: unknown) => fastify.log.warn({ err }, 'could not remove abandoned storage uploads'));

  // ── GET /api/projects/:id/storage ──
  fastify.get<{ Params: { id: string } }>(
    '/api/projects/:id/storage',
    async (request, reply) => {
      const projectId = parseInt(request.params.id, 10);
      if (!projectRepo.findById(projectId))
        return reply.status(404).send({ error: 'Project not found' });
      const settings = storageSettingsRepo.get();
      try {
        const files = await storageClient.list(settings, projectId);
        return { files };
      } catch (err: unknown) {
        return reply.status(502).send({ error: (err as Error).message, code: classifyStorageError(err).code });
      }
    },
  );

  // ── POST /api/projects/:id/storage/upload ──
  fastify.post<{ Params: { id: string } }>(
    '/api/projects/:id/storage/upload',
    { config: { auth: opts.uploadAuth } },
    async (request, reply) => {
      const projectId = parseInt(request.params.id, 10);
      if (!projectRepo.findById(projectId))
        return reply.status(404).send({ error: 'Project not found' });

      const settings = storageSettingsRepo.get();

      return withStorageUpload(request, settings.maxFileSize, async (body) => {
        if ('refusal' in body) return reply.status(body.refusal.status).send(body.refusal.body);
        const { file, prefix: rawPrefix } = body;
        if (rawPrefix !== undefined && typeof rawPrefix !== 'string') return reply.status(400).send({ error: 'Invalid prefix', code: 'invalid_path' });
        const prefix = rawPrefix ?? '';
        try { validateStoragePath(prefix, true, true); } catch { return reply.status(400).send({ error: 'Invalid prefix', code: 'invalid_path' }); }
        const storedName = `${Date.now()}_${sanitizeFileName(file.filename)}`;

        try {
          await storageClient.ensureBucket(settings);
          const storedFile = await storageClient.upload(settings, projectId, storedName, file, file.mimetype, prefix);
          return { ok: true, file: storedFile };
        } catch (err: unknown) {
          return reply.status(502).send({ error: (err as Error).message, code: classifyStorageError(err).code });
        }
      });
    },
  );

  // ── DELETE /api/projects/:id/storage/:filename ──
  fastify.delete<{ Params: { id: string; filename: string } }>(
    '/api/projects/:id/storage/:filename',
    async (request, reply) => {
      const projectId = parseInt(request.params.id, 10);
      if (!projectRepo.findById(projectId))
        return reply.status(404).send({ error: 'Project not found' });

      const settings = storageSettingsRepo.get();
      const filename = request.params.filename;
      try { validateStoragePath(filename, false); } catch { return reply.status(400).send({ error: 'Invalid path', code: 'invalid_path' }); }
      try {
        await storageClient.delete(settings, projectId, filename);
        return { ok: true };
      } catch (err: unknown) {
        return reply.status(502).send({ error: (err as Error).message, code: classifyStorageError(err).code });
      }
    },
  );

  // ── GET /api/projects/:id/storage/:filename/url ──
  fastify.get<{ Params: { id: string; filename: string } }>(
    '/api/projects/:id/storage/:filename/url',
    async (request, reply) => {
      const projectId = parseInt(request.params.id, 10);
      if (!projectRepo.findById(projectId))
        return reply.status(404).send({ error: 'Project not found' });

      const settings = storageSettingsRepo.get();
      const filename = request.params.filename;
      try { validateStoragePath(filename, false); } catch { return reply.status(400).send({ error: 'Invalid path', code: 'invalid_path' }); }
      try {
        const url = await storageClient.getPresignedUrl(settings, projectId, filename);
        return { url };
      } catch (err: unknown) {
        return reply.status(502).send({ error: (err as Error).message, code: classifyStorageError(err).code });
      }
    },
  );

  // ── GET /api/projects/:id/storage/:filename/raw ──
  fastify.get<{ Params: { id: string; filename: string }; Querystring: { download?: string } }>(
    '/api/projects/:id/storage/:filename/raw',
    async (request, reply) => {
      const projectId = parseInt(request.params.id, 10);
      if (!projectRepo.findById(projectId))
        return reply.status(404).send({ error: 'Project not found' });

      const settings = storageSettingsRepo.get();
      const filename = request.params.filename;
      try { validateStoragePath(filename, false); } catch { return reply.status(400).send({ error: 'Invalid path', code: 'invalid_path' }); }
      try {
        const url = await storageClient.getPresignedUrl(settings, projectId, filename);
        const res = await fetch(url);
        if (!res.ok) {
          if (res.status === 404) return reply.status(404).send({ error: 'File not found' });
          return reply.status(502).send({ error: 'Storage access denied', code: classifyStorageError({ $metadata: { httpStatusCode: res.status } }).code });
        }
        const contentType = res.headers.get('content-type') || 'application/octet-stream';
        reply.header('Content-Type', contentType);
        reply.header('Cache-Control', 'public, max-age=3600');
        if (request.query.download === 'true') {
          // Extract original name: strip timestamp prefix (e.g. "1234567890_filename.txt" -> "filename.txt")
          const originalName = filename.replace(/^\d+_/, '') || filename;
          const encoded = encodeURIComponent(originalName);
          reply.header('Content-Disposition', `attachment; filename="${encoded}"; filename*=UTF-8''${encoded}`);
        }
        const buffer = Buffer.from(await res.arrayBuffer());
        return reply.send(buffer);
      } catch (err: unknown) {
        return reply.status(502).send({ error: (err as Error).message, code: classifyStorageError(err).code });
      }
    },
  );

  // ── GET /api/storage/settings ──
  fastify.get('/api/storage/settings', async () => {
    const settings = storageSettingsRepo.get();
    return {
      endpoint: settings.endpoint,
      bucket: settings.bucket,
      region: settings.region,
      maxFileSize: settings.maxFileSize,
      useSsl: settings.useSsl,
    };
  });

  // ── PUT /api/storage/settings ──
  fastify.put('/api/storage/settings', async (request, reply) => {
    const body = request.body as Record<string, unknown>;
    // The limit decides how much one upload may put on this machine's disk, so it is checked, not only the screen's field.
    // A limit saved before this range existed may stay: the screen sends it along with every other change.
    const isUnchanged = body.max_file_size === storageSettingsRepo.get().maxFileSize;
    if (!isUnchanged && !storageMaxFileSize.safeParse(body.max_file_size).success) {
      return reply.status(400).send({ error: `max_file_size must be a whole number of bytes from ${UPLOAD_LIMIT_MIN_MB} to ${STORAGE_UPLOAD_LIMIT_MAX_MB} MB` });
    }
    storageSettingsRepo.update({
      endpoint: body.endpoint as string | undefined,
      accessKey: body.access_key as string | undefined,
      secretKey: body.secret_key as string | undefined,
      bucket: body.bucket as string | undefined,
      region: body.region as string | undefined,
      maxFileSize: body.max_file_size as number | undefined,
      useSsl: body.use_ssl as boolean | undefined,
    });
    return { ok: true };
  });

  done();
};

// ─── File browse routes (servers/:name/files, /directories) ───

export interface FileBrowseRouteOptions {
  serverRepo: IServerRepository;
  projectServerRepo: IProjectServerRepository;
  transportFactory: TransportFactory;
  searchService: FileSearchService;
}

export const fileBrowseRoutes: FastifyPluginCallback<FileBrowseRouteOptions> = (fastify, opts, done) => {
  const { serverRepo, projectServerRepo, transportFactory, searchService } = opts;
  const fileBrowseService = new FileBrowseService(transportFactory);

  // ── GET /api/servers/:name/directories ──
  fastify.get<{ Params: { name: string }; Querystring: { path?: string } }>(
    '/api/servers/:name/directories',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const inputPath = (request.query.path || '').trim();
      if (/[\x00-\x1f]/.test(inputPath)) return reply.status(400).send({ error: 'Invalid path' });
      return fileBrowseService.listDirectories(srv, inputPath);
    },
  );

  // ── GET /api/servers/:name/files ──
  fastify.get<{ Params: { name: string }; Querystring: { path?: string; showHidden?: string } }>(
    '/api/servers/:name/files',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const dirPath = (request.query.path || '').trim();
      if (!dirPath) return reply.status(400).send({ error: 'path query parameter required' });
      if (/[\x00-\x1f]/.test(dirPath)) return reply.status(400).send({ error: 'Invalid path' });
      const showHidden = request.query.showHidden === 'true';

      try {
        return await fileBrowseService.listFiles(srv, dirPath, showHidden);
      } catch (err: unknown) {
        if (err instanceof FileBrowseError) return reply.status(err.status).send({ error: err.message });
        return reply.status(500).send({ error: (err as Error).message });
      }
    },
  );

  // ── GET /api/servers/:name/files/content ──
  fastify.get<{ Params: { name: string }; Querystring: { path?: string } }>(
    '/api/servers/:name/files/content',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const filePath = (request.query.path || '').trim();
      if (/[\x00-\x1f]/.test(filePath)) return reply.status(400).send({ error: 'Invalid path' });
      if (!filePath) return reply.status(400).send({ error: 'path query parameter required' });

      try {
        return await fileBrowseService.getFileContent(srv, filePath);
      } catch (err: unknown) {
        if (err instanceof FileBrowseError) return reply.status(err.status).send(err.code ? { error: err.message, code: err.code } : { error: err.message });
        return reply.status(500).send({ error: (err as Error).message });
      }
    },
  );

  // ── GET /api/servers/:name/files/binary ──
  fastify.get<{ Params: { name: string }; Querystring: { path?: string; projectId?: string } }>(
    '/api/servers/:name/files/binary', async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const path = request.query.path;
      const projectId = Number(request.query.projectId);
      if (!path || /[\x00-\x1f]/.test(path) || !Number.isSafeInteger(projectId) || projectId <= 0) return reply.status(400).send({ error: 'Invalid path or project' });
      const projectServer = projectServerRepo.find(projectId, srv.name);
      if (!projectServer?.workingDirectory) return reply.status(400).send({ error: 'Project server has no working directory' });
      try {
        const ops = transportFactory.getFileOps(srv);
        const target = await ops.realpath(path);
        const root = await ops.realpath(projectServer.workingDirectory);
        if (!isHostPathContained(ops.platform, { target, allowedRoot: root })) return reply.status(400).send({ error: 'target path escapes the allowed directory' });
        const result = await fileBrowseService.readBinary(srv, target);
        return { content: result.data.toString('base64'), mtime: result.mtime, hash: result.hash };
      } catch (err: unknown) {
        if (err instanceof FileBrowseError) return reply.status(err.status).send({ error: err.message, code: err.code });
        return reply.status(500).send({ error: 'Unable to read file' });
      }
    },
  );

  // ── GET /api/servers/:name/files/download ──
  fastify.get<{ Params: { name: string }; Querystring: { path?: string } }>(
    '/api/servers/:name/files/download',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const filePath = (request.query.path || '').trim();
      if (/[\x00-\x1f]/.test(filePath)) return reply.status(400).send({ error: 'Invalid path' });
      if (!filePath) return reply.status(400).send({ error: 'path query parameter required' });

      try {
        const { buffer, contentType, basename } = await fileBrowseService.downloadFile(srv, filePath);
        reply.header('Content-Type', contentType);
        reply.header('Content-Disposition', attachmentDisposition(basename));
        reply.header('Content-Length', buffer.length);
        return reply.send(buffer);
      } catch (err: unknown) {
        if (err instanceof FileBrowseError) return reply.status(err.status).send({ error: err.message });
        return reply.status(500).send({ error: (err as Error).message });
      }
    },
  );

  // ── PUT /api/servers/:name/files/content or binary ──
  for (const kind of ['content', 'binary'] as const) fastify.put<{ Params: { name: string } }>(
    `/api/servers/:name/files/${kind}`,
    { bodyLimit: kind === 'binary' ? 28 * 1024 * 1024 : 1024 * 1024 },
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const body = request.body as Record<string, unknown>;
      const filePath = typeof body.path === 'string' ? body.path.trim() : '';
      if (!filePath) return reply.status(400).send({ error: 'path is required' });
      if (/[\x00-\x1f]/.test(filePath)) return reply.status(400).send({ error: 'Invalid path' });
      if (typeof body.content !== 'string') return reply.status(400).send({ error: 'content is required' });
      const content = body.content;
      if (kind === 'binary' && (content.length > 28 * 1024 * 1024 || !isBase64(content))) {
        return reply.status(400).send({ error: 'Invalid binary content' });
      }
      const force = body.force === true;
      // Optimistic-lock inputs are required unless the caller explicitly opts into `force`. Previously
      // any missing/malformed baseMtime or baseHash silently became `undefined` (typeof-narrowing to
      // "absent" rather than "invalid"), which writeFileContent treats identically to force — the lock
      // was bypassed without the caller ever asking for that. `Number.isFinite` rejects NaN/Infinity in
      // addition to non-numbers; the hash is validated as a 64-hex-digit sha256 so a malformed value
      // can't slip through as "present" only to fail comparison against the real hash in a confusing way.
      let baseMtime: number | undefined;
      let baseHash: string | undefined;
      if (!force) {
        if (typeof body.baseMtime !== 'number' || !Number.isFinite(body.baseMtime)) {
          return reply.status(400).send({ error: 'baseMtime is required unless force is true' });
        }
        if (typeof body.baseHash !== 'string' || !/^[0-9a-f]{64}$/.test(body.baseHash)) {
          return reply.status(400).send({ error: 'baseHash is required unless force is true' });
        }
        baseMtime = body.baseMtime;
        baseHash = body.baseHash;
      }
      const projectId = typeof body.projectId === 'number' ? body.projectId : NaN;
      if (isNaN(projectId)) return reply.status(400).send({ error: 'projectId is required' });

      const ps = projectServerRepo.find(projectId, srv.name);
      if (!ps?.workingDirectory) return reply.status(400).send({ error: 'Project server has no working directory' });

      let writeTargetPath = filePath;
      try {
        const fileOps = transportFactory.getFileOps(srv);
        const parentDir = pathApiFor(fileOps.platform).dirname(filePath);
        // Containment is verified here (ancestor directories resolved to their real path on the target host via
        // assertDirectoryContained, then the target itself below) and the resolved real path is what actually gets
        // written (see writeTargetPath below) — not the raw request path. What this does NOT close: an ancestor
        // directory could be swapped for a symlink pointing outside ps.workingDirectory *after* this check runs but
        // *before* writeFileContent() replaces the file (TOCTOU). Closing that gap requires atomic "resolve + open"
        // primitives the Node fs API doesn't expose today — namely openat2(RESOLVE_BENEATH)/O_BENEATH-style syscalls
        // that refuse to resolve through a symlink race at the kernel level, not just re-check after the fact. The
        // write itself refuses a save target that became a symlink (IFileOps.write: SYMLINK_REFUSED), which closes the
        // narrower case of the target *itself* being swapped after resolveExistingTargetRealPath() below runs. Per this
        // repo's established policy (see the execution-gate TOCTOU notes), the residual race on ancestor directories is
        // accepted and documented rather than worked around with a partial mitigation that would give false confidence.
        await assertDirectoryContained(fileOps, { target: parentDir, allowedRoot: ps.workingDirectory }, 'target path');

        // Parent-directory containment alone doesn't catch a save target that is itself a symlink pointing outside
        // workingDirectory — the write would land at the symlink's target. When the target already exists, resolve its
        // real path and re-verify containment on that (Issue #27 review Critical 2); a target that doesn't exist yet is
        // checked as a new path (its nearest existing ancestor is resolved) and created under the contained parent.
        const existingRealPath = await fileBrowseService.resolveExistingTargetRealPath(srv, filePath);
        if (existingRealPath != null) {
          const resolvedRoot = await fileOps.realpath(ps.workingDirectory);
          if (!isHostPathContained(fileOps.platform, { target: existingRealPath, allowedRoot: resolvedRoot })) {
            return reply.status(400).send({ error: 'target path escapes the allowed directory' });
          }
          // Use the resolved real path — not the original request path — for
          // the actual write, so the verified path is what's acted on rather
          // than the pre-verification value (TOCTOU-adjacent discard).
          writeTargetPath = existingRealPath;
        } else {
          await assertNewPathContained(fileOps, { target: filePath, allowedRoot: ps.workingDirectory }, 'target path');
        }
      } catch (err: unknown) {
        const message = (err as Error).message;
        if (message.includes('escapes the allowed directory') || message.includes('Cannot verify')) {
          return reply.status(400).send({ error: message });
        }
        return reply.status(500).send({ error: message });
      }

      try {
        const result = kind === 'binary'
          ? await fileBrowseService.writeBinary(srv, writeTargetPath, Buffer.from(content, 'base64'), baseMtime, baseHash)
          : await fileBrowseService.writeFileContent(srv, writeTargetPath, content, baseMtime, baseHash);
        return { ok: true, mtime: result.mtime, hash: result.hash };
      } catch (err: unknown) {
        if (err instanceof FileBrowseError) {
          if (err.status === 409) {
            try {
              const parsed = JSON.parse(err.message);
              return reply.status(409).send({ error: 'conflict', currentMtime: parsed.currentMtime });
            } catch {
              return reply.status(409).send({ error: 'conflict' });
            }
          }
          return reply.status(err.status).send({ error: err.message });
        }
        return reply.status(500).send({ error: (err as Error).message });
      }
    },
  );

  // ── POST /api/servers/:name/directories (create a directory, idempotent) ──
  // Project-independent (no `projectId`/containment check) — same reasoning
  // as `GET /api/servers/:name/directories`/`discover-repositories`: this
  // must work BEFORE a `project_servers` row exists, since the project
  // wizard uses it to actually create the working-directory root it is
  // about to save (Issue #87 review, Important finding 1). `path` must be
  // absolute; recursion + idempotency live in `FileBrowseService.ensureDirectory`.
  fastify.post<{ Params: { name: string }; Body: { path?: string } }>(
    '/api/servers/:name/directories',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const targetPath = typeof request.body?.path === 'string' ? request.body.path.trim() : '';
      if (!targetPath) return reply.status(400).send({ error: 'path is required' });
      if (/[\x00-\x1f]/.test(targetPath)) return reply.status(400).send({ error: 'Invalid path' });
      if (!pathApiFor(transportFactory.getFileOps(srv).platform).isAbsolute(targetPath)) return reply.status(400).send({ error: 'path must be absolute' });

      try {
        const result = await fileBrowseService.ensureDirectory(srv, targetPath);
        return { ok: true, created: result.created };
      } catch (err: unknown) {
        if (err instanceof FileBrowseError) return reply.status(err.status).send({ error: err.message });
        return reply.status(500).send({ error: (err as Error).message });
      }
    },
  );

  // ── POST /api/servers/:name/files (create file/directory) ──
  fastify.post<{ Params: { name: string }; Body: { projectId: number; path: string; type: 'file' | 'directory' } }>(
    '/api/servers/:name/files',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const { projectId, path: rawPath, type } = request.body as { projectId: number; path: string; type: 'file' | 'directory' };
      if (!rawPath || !type) return reply.status(400).send({ error: 'path and type are required' });
      if (/[\x00-\x1f]/.test(rawPath)) return reply.status(400).send({ error: 'Invalid path' });
      if (type !== 'file' && type !== 'directory') return reply.status(400).send({ error: 'type must be file or directory' });

      const ps = projectServerRepo.find(projectId, srv.name);
      if (!ps?.workingDirectory) return reply.status(400).send({ error: 'Project server has no working directory' });

      try {
        const fileOps = transportFactory.getFileOps(srv);
        const parentDir = pathApiFor(fileOps.platform).dirname(rawPath);
        await assertDirectoryContained(fileOps, { target: parentDir, allowedRoot: ps.workingDirectory }, 'target path');
        await assertNewPathContained(fileOps, { target: rawPath, allowedRoot: ps.workingDirectory }, 'target path');
        await fileBrowseService.createEntry(srv, rawPath, type);
        return { ok: true };
      } catch (err: unknown) {
        if (err instanceof FileBrowseError) return reply.status(err.status).send({ error: err.message });
        const message = (err as Error).message;
        if (message.includes('escapes the allowed directory') || message.includes('Cannot verify')) {
          return reply.status(400).send({ error: message });
        }
        return reply.status(500).send({ error: message });
      }
    },
  );

  // ── DELETE /api/servers/:name/files (delete file/directory) ──
  fastify.delete<{ Params: { name: string }; Body: { projectId: number; path: string } }>(
    '/api/servers/:name/files',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const { projectId, path: rawPath } = request.body as { projectId: number; path: string };
      if (!rawPath) return reply.status(400).send({ error: 'path is required' });
      if (/[\x00-\x1f]/.test(rawPath)) return reply.status(400).send({ error: 'Invalid path' });

      const api = pathApiFor(transportFactory.getFileOps(srv).platform);
      // A "." or ".." segment would let the last element name something other than what the checks below look at
      // (<root>/.. is the root's parent; <root>\.git\. is .git on Windows).
      if (rawPath.split(/[\\/]+/).some((segment) => segment === '.' || segment === '..')) return reply.status(400).send({ error: 'Invalid path' });

      const ps = projectServerRepo.find(projectId, srv.name);
      if (!ps?.workingDirectory) return reply.status(400).send({ error: 'Project server has no working directory' });

      try {
        const fileOps = transportFactory.getFileOps(srv);
        const parentDir = api.dirname(rawPath);
        const resolvedParent = await assertDirectoryContained(fileOps, { target: parentDir, allowedRoot: ps.workingDirectory }, 'target path');
        const resolvedRoot = await fileOps.realpath(ps.workingDirectory);
        // What is deleted is the checked path itself (the contained parent + the last element), not the raw request.
        const resolvedTarget = api.join(resolvedParent, api.basename(rawPath));
        // Same rule as the containment check below (relative(), so `C:\Work` and `c:\work\` are one place on Windows).
        if (isSameHostPath(fileOps.platform, resolvedRoot, resolvedTarget)) return reply.status(400).send({ error: 'Cannot delete the root directory' });
        if (!isHostPathContained(fileOps.platform, { target: resolvedTarget, allowedRoot: resolvedRoot })) {
          return reply.status(400).send({ error: 'target path escapes the allowed directory' });
        }
        // On Windows a short name (GIT~1) is `.git` too: when the target is not a link, the name the host resolves it to counts.
        const targetStat = await fileOps.stat(resolvedTarget, { followLinks: false });
        const hostName = targetStat && targetStat.kind !== 'symlink' ? api.basename(await fileOps.realpath(resolvedTarget)) : api.basename(resolvedTarget);
        if (isGitDirectoryName(fileOps.platform, api.basename(resolvedTarget)) || isGitDirectoryName(fileOps.platform, hostName)) return reply.status(400).send({ error: 'Cannot delete .git directory' });

        await fileBrowseService.deleteEntry(srv, resolvedTarget);
        return { ok: true };
      } catch (err: unknown) {
        if (err instanceof FileBrowseError) return reply.status(err.status).send({ error: err.message });
        const message = (err as Error).message;
        if (message.includes('escapes the allowed directory') || message.includes('Cannot verify')) {
          return reply.status(400).send({ error: message });
        }
        return reply.status(500).send({ error: message });
      }
    },
  );

  // ── PATCH /api/servers/:name/files (rename file/directory) ──
  fastify.patch<{ Params: { name: string }; Body: { projectId: number; path: string; newName: string } }>(
    '/api/servers/:name/files',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });
      const { projectId, path: rawPath, newName } = request.body as { projectId: number; path: string; newName: string };
      if (!rawPath || !newName) return reply.status(400).send({ error: 'path and newName are required' });
      if (/[\x00-\x1f]/.test(rawPath) || /[\x00-\x1f]/.test(newName)) return reply.status(400).send({ error: 'Invalid path' });
      if (newName.includes('/') || newName.includes('\\')) return reply.status(400).send({ error: 'newName must not contain path separators' });

      const ps = projectServerRepo.find(projectId, srv.name);
      if (!ps?.workingDirectory) return reply.status(400).send({ error: 'Project server has no working directory' });

      try {
        const fileOps = transportFactory.getFileOps(srv);
        const api = pathApiFor(fileOps.platform);
        await assertDirectoryContained(fileOps, { target: api.dirname(rawPath), allowedRoot: ps.workingDirectory }, 'source path');
        await assertNewPathContained(fileOps, { target: api.join(api.dirname(rawPath), newName), allowedRoot: ps.workingDirectory }, 'destination path');

        await fileBrowseService.renameEntry(srv, rawPath, newName);
        return { ok: true };
      } catch (err: unknown) {
        if (err instanceof FileBrowseError) return reply.status(err.status).send({ error: err.message });
        const message = (err as Error).message;
        if (message.includes('escapes the allowed directory') || message.includes('Cannot verify')) {
          return reply.status(400).send({ error: message });
        }
        return reply.status(500).send({ error: message });
      }
    },
  );

  // ── GET /api/servers/:name/files/search ──
  fastify.get<{ Params: { name: string }; Querystring: { q?: string; project_id?: string; root?: string; case?: string; whole_word?: string; regex?: string; include?: string; exclude?: string } }>(
    '/api/servers/:name/files/search',
    async (request, reply) => {
      const srv = serverRepo.findByName(request.params.name);
      if (!srv) return reply.status(404).send({ error: 'Server not found' });

      const q = (request.query.q || '').trim();
      if (!q) return reply.status(400).send({ error: 'q is required' });
      if (q.length > 200) return reply.status(400).send({ error: 'q must be 200 characters or fewer' });
      if (/[\x00-\x1f]/.test(q)) return reply.status(400).send({ error: 'Invalid query' });

      const projectId = parseInt(request.query.project_id || '', 10);
      if (isNaN(projectId)) return reply.status(400).send({ error: 'project_id is required' });

      if (/[\x00-\x1f]/.test(request.query.include || '') || /[\x00-\x1f]/.test(request.query.exclude || '')) {
        return reply.status(400).send({ error: 'Invalid search patterns' });
      }
      // The most a search request to the host may carry (the agent refuses more); the defaults take some of the exclude list.
      const globsTooMany = (value: string | undefined, limit: number): boolean => {
        const globs = (value || '').split(',').map((glob) => glob.trim()).filter(Boolean);
        return globs.length > limit || globs.some((glob) => glob.length > MAX_SEARCH_GLOB_LENGTH);
      };
      if (globsTooMany(request.query.include, MAX_SEARCH_GLOBS) || globsTooMany(request.query.exclude, MAX_SEARCH_GLOBS - SEARCH_DEFAULT_EXCLUDES)) {
        return reply.status(400).send({ error: 'Too many or too long search patterns' });
      }

      const ps = projectServerRepo.find(projectId, srv.name);
      if (!ps?.workingDirectory) return reply.status(400).send({ error: 'Project server has no working directory' });

      let root = (request.query.root || '').trim() || ps.workingDirectory;
      if (/[\x00-\x1f]/.test(root)) return reply.status(400).send({ error: 'Invalid root path' });

      try {
        root = await assertDirectoryContained(transportFactory.getFileOps(srv), { target: root, allowedRoot: ps.workingDirectory }, 'search root');
      } catch (err: unknown) {
        const message = (err as Error).message;
        if (message.includes('escapes the allowed directory') || message.includes('Cannot verify')) {
          return reply.status(400).send({ error: message });
        }
        return reply.status(500).send({ error: message });
      }

      try {
        const result = await searchService.search(srv, {
          query: q,
          root,
          caseSensitive: request.query.case === 'true',
          wholeWord: request.query.whole_word === 'true',
          regex: request.query.regex === 'true',
          include: request.query.include || undefined,
          excludeExtra: request.query.exclude || undefined,
        });
        return result;
      } catch (err: unknown) {
        if (err instanceof FileBrowseError) return reply.status(err.status).send({ error: err.message });
        return reply.status(500).send({ error: (err as Error).message });
      }
    },
  );

  done();
};

export default storageRoutes;
