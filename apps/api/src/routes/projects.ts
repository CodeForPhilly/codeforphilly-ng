/**
 * Project routes:
 *   GET    /api/projects
 *   GET    /api/projects/:slug
 *   POST   /api/projects
 *   PATCH  /api/projects/:slug
 *   DELETE /api/projects/:slug
 *   POST   /api/projects/:slug/restore
 *   POST   /api/projects/:slug/change-maintainer   (410: removed)
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ok, paginated } from '../lib/response.js';
import { ApiNotFoundError, ApiValidationError, GoneError } from '../lib/errors.js';
import { getCallerSession } from '../services/permissions.js';
import { buildTransactionOptions } from '../store/commit-meta.js';
import type { CreateProjectInput, UpdateProjectInput } from '../services/project.write.js';

export async function projectRoutes(fastify: FastifyInstance): Promise<void> {
  // GET /api/projects
  fastify.get(
    '/api/projects',
    {
      schema: {
        tags: ['projects'],
        summary: 'List/browse projects',
        querystring: {
          type: 'object',
          properties: {
            q: { type: 'string' },
            stage: { type: 'string' },
            stageIn: { type: 'string' },
            tag: { type: 'array', items: { type: 'string' } },
            admin: { type: 'string' },
            maintainer: { type: 'string' },
            memberSlug: { type: 'string' },
            helpWanted: { type: 'boolean' },
            featured: { type: 'boolean' },
            includeDeleted: { type: 'boolean' },
            sort: { type: 'string' },
            page: { type: 'integer', minimum: 1 },
            perPage: { type: 'integer', minimum: 1, maximum: 100 },
          },
          additionalProperties: false,
        },
      },
    },
    async (request) => {
      const q = request.query as Record<string, unknown>;

      const opts = {
        q: q['q'] as string | undefined,
        stage: q['stage'] as string | undefined,
        stageIn: q['stageIn'] ? String(q['stageIn']).split(',') : undefined,
        tag: q['tag'] as string[] | undefined,
        // `maintainer` stays as an alias so old links keep working (specs/api/projects.md).
        admin: (q['admin'] ?? q['maintainer']) as string | undefined,
        memberSlug: q['memberSlug'] as string | undefined,
        helpWanted: q['helpWanted'] as boolean | undefined,
        featured: q['featured'] as boolean | undefined,
        includeDeleted: q['includeDeleted'] as boolean | undefined,
        sort: q['sort'] as string | undefined,
        page: q['page'] as number | undefined,
        perPage: q['perPage'] as number | undefined,
      };

      const caller = getCallerSession(request);
      const isStaff =
        caller?.accountLevel === 'staff' || caller?.accountLevel === 'administrator';

      // Non-staff cannot use includeDeleted
      if (opts.includeDeleted && !isStaff) {
        opts.includeDeleted = undefined;
      }

      const result = fastify.services.projects.list(opts);

      if ('error' in result) {
        if (result.error === 'invalid_sort') {
          throw new ApiValidationError('Unknown sort key', { sort: 'unknown sort key' });
        }
        throw new ApiValidationError('Invalid filter parameter');
      }

      const page = Math.max(1, opts.page ?? 1);
      const perPage = Math.min(100, Math.max(1, opts.perPage ?? 30));

      return {
        ...paginated(result.items, {
          page,
          perPage,
          totalItems: result.totalItems,
          totalPages: Math.ceil(result.totalItems / perPage),
        }),
        metadata: {
          timestamp: new Date().toISOString(),
          page,
          perPage,
          totalItems: result.totalItems,
          totalPages: Math.ceil(result.totalItems / perPage),
          facets: result.facets,
        },
      };
    },
  );

  // GET /api/projects/:slug
  fastify.get(
    '/api/projects/:slug',
    {
      schema: {
        tags: ['projects'],
        summary: 'Fetch a single project',
        params: {
          type: 'object',
          properties: {
            slug: { type: 'string' },
          },
          required: ['slug'],
        },
      },
    },
    async (request) => {
      const { slug } = request.params as { slug: string };
      const caller = getCallerSession(request);

      const project = await fastify.services.projects.get(slug, caller);
      if (!project) {
        throw new ApiNotFoundError(`Project '${slug}' not found`);
      }

      return ok(project);
    },
  );

  // POST /api/projects
  fastify.post('/api/projects', {
    schema: {
      tags: ['projects'],
      summary: 'Create a project',
      body: { type: 'object' },
    },
  }, async (request, reply) => {
    const input = (request.body ?? {}) as CreateProjectInput;
    const result = await fastify.store.transact(
      buildTransactionOptions({
        request,
        action: 'project.create',
        subjectType: 'project',
        responseCode: 201,
      }),
      async (tx) => fastify.services.projectsWrite.create(tx, input, request.session),
    );
    result.value.stateApply.apply(fastify.inMemoryState, fastify.fts);
    reply.code(201);
    return ok(await fastify.services.projects.get(result.value.project.slug, getCallerSession(request)));
  });

  // PATCH /api/projects/:slug
  fastify.patch('/api/projects/:slug', {
    schema: {
      tags: ['projects'],
      summary: 'Update a project',
      params: { type: 'object', properties: { slug: { type: 'string' } }, required: ['slug'] },
      body: { type: 'object' },
    },
  }, async (request) => {
    const { slug } = request.params as { slug: string };
    const input = (request.body ?? {}) as UpdateProjectInput;
    const result = await fastify.store.transact(
      buildTransactionOptions({
        request,
        action: 'project.update',
        subjectType: 'project',
        subjectSlug: slug,
        responseCode: 200,
      }),
      async (tx) => fastify.services.projectsWrite.update(tx, slug, input, request.session),
    );
    result.value.stateApply.apply(fastify.inMemoryState, fastify.fts);
    return ok(await fastify.services.projects.get(result.value.project.slug, getCallerSession(request)));
  });

  // DELETE /api/projects/:slug
  fastify.delete('/api/projects/:slug', {
    schema: {
      tags: ['projects'],
      summary: 'Soft-delete a project',
      params: { type: 'object', properties: { slug: { type: 'string' } }, required: ['slug'] },
    },
  }, async (request, reply) => {
    const { slug } = request.params as { slug: string };
    const result = await fastify.store.transact(
      buildTransactionOptions({
        request,
        action: 'project.soft-delete',
        subjectType: 'project',
        subjectSlug: slug,
        responseCode: 204,
      }),
      async (tx) => fastify.services.projectsWrite.softDelete(tx, slug, request.session),
    );
    result.value.stateApply.apply(fastify.inMemoryState, fastify.fts);
    return reply.code(204).send();
  });

  // POST /api/projects/:slug/restore
  fastify.post('/api/projects/:slug/restore', {
    schema: {
      tags: ['projects'],
      summary: 'Restore a soft-deleted project',
      params: { type: 'object', properties: { slug: { type: 'string' } }, required: ['slug'] },
    },
  }, async (request) => {
    const { slug } = request.params as { slug: string };
    const result = await fastify.store.transact(
      buildTransactionOptions({
        request,
        action: 'project.restore',
        subjectType: 'project',
        subjectSlug: slug,
        responseCode: 200,
      }),
      async (tx) => fastify.services.projectsWrite.restore(tx, slug, request.session),
    );
    result.value.stateApply.apply(fastify.inMemoryState, fastify.fts);
    return ok(await fastify.services.projects.get(result.value.project.slug, getCallerSession(request)));
  });

  // POST /api/projects/:slug/change-maintainer — removed: a project has any
  // number of admins, managed through PATCH …/members/:personSlug
  // (specs/api/projects.md → Admins). Answers 410 for one release; remove
  // this handler in the release after next, so the path 404s.
  fastify.post('/api/projects/:slug/change-maintainer', {
    schema: {
      tags: ['projects'],
      summary: 'Removed: make admins through PATCH …/members/:personSlug',
      params: { type: 'object', properties: { slug: { type: 'string' } }, required: ['slug'] },
    },
  }, async () => {
    throw new GoneError(
      'A project has no single maintainer any more; make admins with PATCH /api/projects/:slug/members/:personSlug',
    );
  });
}

// Helper kept exported for parallel test code; not currently used elsewhere.
export type { FastifyRequest as _RouteReq };
