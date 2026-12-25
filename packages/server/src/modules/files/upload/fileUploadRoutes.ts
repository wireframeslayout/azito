import type { FastifyPluginCallback, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { IProjectServerRepository } from '../../projects/ProjectServer';
import type { IServerRepository } from '../../servers/Server';
import type { TransportFactory } from '../../servers/transport/TransportFactory';
import type { IFileOps } from '../../../shared/fs/fileOps';
import { pathApiFor } from '../../../shared/os/hostPath';
import { requireOperator } from '../../../shared/auth/requireOperator';
import { checkUpload } from './checkUpload';
import { receiveUpload } from './receiveUpload';
import { MAX_UPLOAD_FILE_SIZE, MIN_UPLOAD_FILE_SIZE, type SqliteFileUploadSettingsRepository } from './SqliteFileUploadSettingsRepository';
import type { SqliteUploadStagingRepository } from './SqliteUploadStagingRepository';
import { toUploadError, UploadError } from './uploadErrors';
import { UploadStaging, type UploadLog } from './uploadStaging';
import { ensureFolder, resolveDestination, resolveTarget, type UploadDestination } from './uploadTargets';
import { registerRoute } from '../../../shared/http/registerRoute';

export interface FileUploadRouteOptions {
  serverRepo: Pick<IServerRepository, 'findByName'>;
  projectServerRepo: Pick<IProjectServerRepository, 'find'>;
  transportFactory: Pick<TransportFactory, 'getFileOps'>;
  uploadSettingsRepo: SqliteFileUploadSettingsRepository;
  stagingRepo: SqliteUploadStagingRepository;
}

const MAX_CHECKED_PATHS = 10_000;
const text = z.string().min(1).max(4096);
const whereSchema = z.object({ projectId: z.coerce.number().int().positive(), destination: text });
const checkSchema = whereSchema.extend({ paths: z.array(text).max(MAX_CHECKED_PATHS) });
const directorySchema = whereSchema.extend({ path: text });
const fileSchema = whereSchema.extend({
  path: text,
  size: z.coerce.number().int().nonnegative(),
  conflict: z.enum(['fail', 'keepBoth', 'overwrite']),
  expectMtimeMs: z.coerce.number().optional(),
  expectSha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
}).refine((body) => body.conflict !== 'overwrite' || (body.expectMtimeMs !== undefined && body.expectSha256 !== undefined), {
  message: 'expectMtimeMs and expectSha256 are required to overwrite',
});
const settingsSchema = z.object({ maxFileSize: z.number().int().min(MIN_UPLOAD_FILE_SIZE).max(MAX_UPLOAD_FILE_SIZE) });

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new UploadError(400, 'failed', parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join(', '));
  return parsed.data;
}

function refuse(reply: FastifyReply, err: unknown): FastifyReply {
  const refused = toUploadError(err);
  if (!refused) throw err;
  return reply.status(refused.status).send({ error: refused.message, code: refused.code });
}

/**
 * Uploads from the file explorer. Like the save / create file APIs they declare no `auth`, so only an operator reaches them,
 * and they write only inside the working directory of the project on that server.
 */
export const fileUploadRoutes: FastifyPluginCallback<FileUploadRouteOptions> = (fastify, opts, done) => {
  const { uploadSettingsRepo } = opts;

  async function locate(
    serverName: string, where: { projectId: number; destination: string }, log: UploadLog,
  ): Promise<{ ops: IFileOps; staging: UploadStaging; destination: UploadDestination }> {
    const server = opts.serverRepo.findByName(serverName);
    if (!server) throw new UploadError(404, 'not_found', 'Server not found');
    const workingDirectory = opts.projectServerRepo.find(where.projectId, server.name)?.workingDirectory;
    if (!workingDirectory) throw new UploadError(400, 'outside', 'Project server has no working directory');
    const ops = opts.transportFactory.getFileOps(server);
    const staging = new UploadStaging(ops, server.name, opts.stagingRepo, log);
    return { ops, staging, destination: await resolveDestination(ops, workingDirectory, where.destination) };
  }

  registerRoute(fastify, 'POST /api/servers/:name/files/upload/check', async (request, reply) => {
    try {
      const body = parse(checkSchema, request.body);
      const { staging, destination } = await locate(request.params.name, body, request.log);
      return { ...(await checkUpload(staging, destination, body.paths)), maxFileSize: uploadSettingsRepo.get().maxFileSize };
    } catch (err) {
      return refuse(reply, err);
    }
  }, { bodyLimit: 8 * 1024 * 1024 });

  registerRoute(fastify, 'POST /api/servers/:name/files/upload/directory', async (request, reply) => {
    try {
      const body = parse(directorySchema, request.body);
      const { ops, destination } = await locate(request.params.name, body, request.log);
      const { parent, name } = await resolveTarget(ops, destination, body.path);
      await ensureFolder(ops, destination, pathApiFor(ops.platform).join(parent, name));
      return { ok: true as const };
    } catch (err) {
      return refuse(reply, err);
    }
  });

  // Multipart: the fields first, then one file, which is streamed to the host as it arrives.
  registerRoute(fastify, 'POST /api/servers/:name/files/upload', async (request, reply) => {
    const { maxFileSize } = uploadSettingsRepo.get();
    const fields: Record<string, unknown> = {};
    // Its own limit: the limit other multipart routes get from the plugin is not raised with this one.
    for await (const part of request.parts({ limits: { fileSize: maxFileSize, files: 1, fields: 10 } })) {
      if (part.type === 'field') {
        fields[part.fieldname] = part.value;
        continue;
      }
      try {
        const body = parse(fileSchema, fields);
        if (body.size > maxFileSize) throw new UploadError(413, 'too_large', 'The file is over the upload size limit');
        const { staging, destination } = await locate(request.params.name, body, request.log);
        const uploaded = await receiveUpload(staging, destination, {
          relativePath: body.path,
          size: body.size,
          conflict: body.conflict,
          expect: body.conflict === 'overwrite' && body.expectMtimeMs !== undefined ? { mtimeMs: body.expectMtimeMs, sha256: body.expectSha256 } : undefined,
          // Leaving the loop early must not destroy the part: the rest of the body is drained below so that the answer arrives.
          content: part.file.iterator({ destroyOnReturn: false }),
          isTruncated: () => part.file.truncated,
          isAborted: () => request.raw.aborted,
        });
        return { ok: true as const, file: uploaded };
      } catch (err) {
        part.file.resume();
        return refuse(reply, err);
      }
    }
    return reply.status(400).send({ error: 'No file uploaded', code: 'failed' });
  });

  registerRoute(fastify, 'GET /api/files/upload-settings', async () => uploadSettingsRepo.get());

  registerRoute(fastify, 'PUT /api/files/upload-settings', async (request, reply) => {
    try {
      const body = parse(settingsSchema, request.body);
      uploadSettingsRepo.update(body);
      return { ok: true as const };
    } catch (err) {
      return refuse(reply, err);
    }
  }, { preHandler: requireOperator('files.upload-settings') });

  done();
};
