/**
 * Project application routes (specs/api/projects-applications.md):
 *   POST /api/projects/:slug/applications
 *   POST /api/projects/:slug/applications/mine/close
 *   GET  /api/projects/:slug/applications
 *   POST /api/projects/:slug/applications/:personSlug/accept
 *   POST /api/projects/:slug/applications/:personSlug/close
 *
 * Commit bodies never quote the offer or a closing note (the default commit
 * message carries the method and path only). The note is passed straight to
 * the applicant's email and stored nowhere, logs included.
 */
import type { FastifyInstance } from 'fastify';

import { ok } from '../lib/response.js';
import { buildTransactionOptions } from '../store/commit-meta.js';
import { personBySlug } from '../store/memory/state.js';
import { serializeApplication } from '../services/project-application.js';
import { serializeProjectMembership } from '../services/serializers/project.js';

const PROJECT_PARAMS = { type: 'object', properties: { slug: { type: 'string' } }, required: ['slug'] } as const;
const PERSON_PARAMS = {
  type: 'object',
  properties: { slug: { type: 'string' }, personSlug: { type: 'string' } },
  required: ['slug', 'personSlug'],
} as const;

export async function projectApplicationRoutes(fastify: FastifyInstance): Promise<void> {
  const apps = () => fastify.services.applications;

  // POST /api/projects/:slug/applications — apply
  fastify.post('/api/projects/:slug/applications', {
    schema: {
      tags: ['project-applications'],
      summary: 'Apply to join the project',
      params: PROJECT_PARAMS,
      body: {
        type: 'object',
        properties: {
          roleIds: { type: 'array', items: { type: 'string' } },
          offer: { type: ['string', 'null'] },
        },
      },
    },
  }, async (request, reply) => {
    const { slug } = request.params as { slug: string };
    const body = (request.body ?? {}) as { roleIds?: string[]; offer?: string | null };
    const now = new Date();
    const result = await fastify.store.transact(
      buildTransactionOptions({
        request,
        action: 'project-membership.apply',
        subjectType: 'project-membership',
        subjectSlug: `${slug}/${request.session.person?.slug ?? 'anon'}`,
        responseCode: 201,
      }),
      async (tx) => apps().apply(tx, slug, body, request.session, now),
    );
    result.value.stateApply.apply(fastify.inMemoryState, fastify.fts);
    const m = result.value.membership;
    apps().noteSubmission(m.personSlug, m.projectSlug, now);
    // Old enough to skip the hold: admins hear now (notifiedAt is in this commit).
    if (result.value.notifyNow) {
      void fastify.applicationNotices
        .toAdmins(m, false)
        .catch((err: unknown) => fastify.log.error({ err }, 'application notice failed'));
    }
    reply.code(201);
    return ok({
      state: m.state,
      application: serializeApplication(fastify.inMemoryState, m.application!, { withDecidedBy: false }),
    });
  });

  // POST /api/projects/:slug/applications/mine/close — the applicant closes their own
  fastify.post('/api/projects/:slug/applications/mine/close', {
    schema: { tags: ['project-applications'], summary: 'Close your own open application', params: PROJECT_PARAMS },
  }, async (request) => {
    const { slug } = request.params as { slug: string };
    const result = await fastify.store.transact(
      buildTransactionOptions({
        request,
        action: 'project-membership.close',
        subjectType: 'project-membership',
        subjectSlug: `${slug}/${request.session.person?.slug ?? 'anon'}`,
        responseCode: 200,
        extraTrailers: { 'Closed-By': 'applicant' },
      }),
      async (tx) => apps().closeMine(tx, slug, request.session),
    );
    result.value.stateApply.apply(fastify.inMemoryState, fastify.fts);
    const m = result.value.membership;
    return ok({
      state: m.state,
      application: serializeApplication(fastify.inMemoryState, m.application!, { withDecidedBy: false }),
    });
  });

  // GET /api/projects/:slug/applications — admins and staff
  fastify.get('/api/projects/:slug/applications', {
    schema: {
      tags: ['project-applications'],
      summary: "List the project's applications",
      params: PROJECT_PARAMS,
      querystring: {
        type: 'object',
        properties: {
          status: { type: 'string' },
          page: { type: 'integer', minimum: 1 },
          perPage: { type: 'integer', minimum: 1, maximum: 100 },
        },
      },
    },
  }, async (request) => {
    const { slug } = request.params as { slug: string };
    const q = request.query as { status?: string; page?: number; perPage?: number };
    const result = apps().list(slug, q, request.session);
    const page = Math.max(1, q.page ?? 1);
    const perPage = Math.min(100, Math.max(1, q.perPage ?? 20));
    return {
      success: true,
      data: result.items,
      metadata: {
        timestamp: new Date().toISOString(),
        page,
        perPage,
        totalItems: result.totalItems,
        totalPages: Math.ceil(result.totalItems / perPage),
        counts: result.counts,
      },
    };
  });

  // POST /api/projects/:slug/applications/:personSlug/accept
  fastify.post('/api/projects/:slug/applications/:personSlug/accept', {
    schema: {
      tags: ['project-applications'],
      summary: 'Accept an application',
      params: PERSON_PARAMS,
      body: {
        type: ['object', 'null'],
        properties: {
          role: { type: ['string', 'null'] },
          fillRoleIds: { type: 'array', items: { type: 'string' } },
          isAdmin: { type: 'boolean' },
        },
      },
    },
  }, async (request) => {
    const { slug, personSlug } = request.params as { slug: string; personSlug: string };
    const body = (request.body ?? {}) as { role?: string | null; isAdmin?: boolean; fillRoleIds?: string[] };
    const result = await fastify.store.transact(
      buildTransactionOptions({
        request,
        action: 'project-membership.accept',
        subjectType: 'project-membership',
        subjectSlug: `${slug}/${personSlug}`,
        responseCode: 200,
      }),
      async (tx) => apps().accept(tx, slug, personSlug, body, request.session),
    );
    result.value.stateApply.apply(fastify.inMemoryState, fastify.fts);
    const m = result.value.membership;
    void fastify.applicationNotices
      .toApplicant(m, 'accepted')
      .catch((err: unknown) => fastify.log.error({ err }, 'application decision email failed'));
    return ok(serializeProjectMembership(m, personBySlug(fastify.inMemoryState, m.personSlug), { showVia: true }));
  });

  // POST /api/projects/:slug/applications/:personSlug/close — "Close application"
  fastify.post('/api/projects/:slug/applications/:personSlug/close', {
    schema: {
      tags: ['project-applications'],
      summary: 'Close an application (the applicant stays a follower)',
      params: PERSON_PARAMS,
      body: { type: ['object', 'null'], properties: { note: { type: ['string', 'null'] } } },
    },
  }, async (request) => {
    const { slug, personSlug } = request.params as { slug: string; personSlug: string };
    const body = (request.body ?? {}) as { note?: string | null };
    const result = await fastify.store.transact(
      buildTransactionOptions({
        request,
        action: 'project-membership.close',
        subjectType: 'project-membership',
        subjectSlug: `${slug}/${personSlug}`,
        responseCode: 200,
        extraTrailers: { 'Closed-By': 'admin' },
      }),
      async (tx) => apps().close(tx, slug, personSlug, body, request.session),
    );
    result.value.stateApply.apply(fastify.inMemoryState, fastify.fts);
    const { membership: m, note } = result.value;
    void fastify.applicationNotices
      .toApplicant(m, 'closed', note)
      .catch((err: unknown) => fastify.log.error({ err }, 'application decision email failed'));
    return ok({
      state: m.state,
      application: serializeApplication(fastify.inMemoryState, m.application!, { withDecidedBy: true }),
    });
  });
}
