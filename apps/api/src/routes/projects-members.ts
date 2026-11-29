/**
 * Project membership routes (specs/api/projects-members.md):
 *   POST   /api/projects/:slug/members
 *   PATCH  /api/projects/:slug/members/:personSlug
 *   DELETE /api/projects/:slug/members/:personSlug
 *   POST   /api/projects/:slug/members/leave
 *   POST   /api/projects/:slug/members/join      (410: removed)
 *   POST   /api/projects/:slug/follow
 *   DELETE /api/projects/:slug/follow
 *   PATCH  /api/projects/:slug/follow
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ProjectMembership } from '@cfp/shared/schemas';
import { ok } from '../lib/response.js';
import { ApiValidationError, GoneError } from '../lib/errors.js';
import { buildTransactionOptions } from '../store/commit-meta.js';
import { personBySlug } from '../store/memory/state.js';
import { serializeProjectMembership } from '../services/serializers/project.js';
import { hasDeliverableEmail, isProjectAdmin } from '../services/memberships.js';
import type { MembershipPatch } from '../services/project-membership.write.js';

const SLUG_PARAMS = {
  type: 'object',
  properties: { slug: { type: 'string' }, personSlug: { type: 'string' } },
  required: ['slug', 'personSlug'],
} as const;

export async function projectMembershipRoutes(fastify: FastifyInstance): Promise<void> {
  /** `via` is shown only to project admins and staff. */
  const canSeeVia = (request: FastifyRequest, projectSlug: string): boolean => {
    const level = request.session.accountLevel;
    if (level === 'staff' || level === 'administrator') return true;
    const slug = request.session.person?.slug;
    return slug !== undefined && isProjectAdmin(fastify.inMemoryState, projectSlug, slug);
  };
  const respond = (m: ProjectMembership, showVia: boolean) =>
    ok(serializeProjectMembership(m, personBySlug(fastify.inMemoryState, m.personSlug), { showVia }));

  // POST /api/projects/:slug/members — add
  fastify.post('/api/projects/:slug/members', {
    schema: {
      tags: ['project-memberships'],
      summary: 'Add a person as a member, at once',
      params: { type: 'object', properties: { slug: { type: 'string' } }, required: ['slug'] },
      body: {
        type: 'object',
        properties: {
          personSlug: { type: 'string' },
          role: { type: ['string', 'null'] },
          isAdmin: { type: 'boolean' },
        },
        required: ['personSlug'],
      },
    },
  }, async (request, reply) => {
    const { slug } = request.params as { slug: string };
    const body = request.body as { personSlug: string; role?: string | null; isAdmin?: boolean };
    const result = await fastify.store.transact(
      buildTransactionOptions({
        request,
        action: 'project-membership.add',
        subjectType: 'project-membership',
        subjectSlug: `${slug}/${body.personSlug}`,
        responseCode: 201,
      }),
      async (tx) => fastify.services.projectMembershipsWrite.add(tx, slug, body, request.session),
    );
    result.value.stateApply.apply(fastify.inMemoryState, fastify.fts);

    // The added person hears about it: fire-and-forget, address read at send time.
    const { person, project } = result.value;
    const addedByName = request.session.person?.fullName ?? 'A project admin';
    void (async () => {
      const profile = await fastify.store.private.getProfile(person.id);
      if (!profile || !hasDeliverableEmail(profile)) {
        fastify.log.info({ project: project.slug, person: person.slug }, 'member added: no deliverable email; skipped');
        return;
      }
      await fastify.notifier.notifyMemberAdded({
        email: profile.email,
        fullName: person.fullName,
        projectTitle: project.title,
        projectSlug: project.slug,
        addedByName,
      });
    })().catch((err: unknown) => fastify.log.error({ err }, 'member added notification failed'));

    reply.code(201);
    return respond(result.value.membership, true);
  });

  // PATCH /api/projects/:slug/members/:personSlug — promote / demote / update
  fastify.patch('/api/projects/:slug/members/:personSlug', {
    schema: {
      tags: ['project-memberships'],
      summary: 'Update a member: role, admin flag',
      params: SLUG_PARAMS,
      body: {
        type: 'object',
        properties: {
          role: { type: ['string', 'null'] },
          isAdmin: { type: 'boolean' },
          confirmLastAdmin: { type: 'boolean' },
        },
      },
    },
  }, async (request) => {
    const { slug, personSlug } = request.params as { slug: string; personSlug: string };
    const body = (request.body ?? {}) as MembershipPatch;
    const transition = fastify.services.projectMembershipsWrite.patchTransition(slug, personSlug, body);
    const result = await fastify.store.transact(
      buildTransactionOptions({
        request,
        action: `project-membership.${transition}`,
        subjectType: 'project-membership',
        subjectSlug: `${slug}/${personSlug}`,
        responseCode: 200,
      }),
      async (tx) =>
        fastify.services.projectMembershipsWrite.update(tx, slug, personSlug, body, request.session),
    );
    result.value.stateApply.apply(fastify.inMemoryState, fastify.fts);
    return respond(result.value.membership, canSeeVia(request, slug));
  });

  // DELETE /api/projects/:slug/members/:personSlug — remove
  fastify.delete('/api/projects/:slug/members/:personSlug', {
    schema: {
      tags: ['project-memberships'],
      summary: 'Remove a member (deletes the record)',
      params: SLUG_PARAMS,
      querystring: {
        type: 'object',
        properties: { confirmLastAdmin: { type: 'boolean' } },
      },
    },
  }, async (request, reply) => {
    const { slug, personSlug } = request.params as { slug: string; personSlug: string };
    const { confirmLastAdmin } = (request.query ?? {}) as { confirmLastAdmin?: boolean };
    const result = await fastify.store.transact(
      buildTransactionOptions({
        request,
        action: 'project-membership.remove',
        subjectType: 'project-membership',
        subjectSlug: `${slug}/${personSlug}`,
        responseCode: 204,
      }),
      async (tx) =>
        fastify.services.projectMembershipsWrite.remove(tx, slug, personSlug, { confirmLastAdmin }, request.session),
    );
    result.value.stateApply.apply(fastify.inMemoryState, fastify.fts);
    return reply.code(204).send();
  });

  // POST /api/projects/:slug/members/join — removed: membership comes from an
  // accepted application or an admin's add. Answers 410 for one release;
  // remove this handler in the release after next, so the path 404s.
  fastify.post('/api/projects/:slug/members/join', {
    schema: {
      tags: ['project-memberships'],
      summary: 'Removed: apply to join instead',
      params: { type: 'object', properties: { slug: { type: 'string' } }, required: ['slug'] },
    },
  }, async () => {
    throw new GoneError(
      'Open join is gone: apply to the project, or ask one of its admins to add you',
      'join_removed',
    );
  });

  // POST /api/projects/:slug/members/leave — member → follower, or deleted
  fastify.post('/api/projects/:slug/members/leave', {
    schema: {
      tags: ['project-memberships'],
      summary: 'Leave the project',
      params: { type: 'object', properties: { slug: { type: 'string' } }, required: ['slug'] },
      body: {
        type: ['object', 'null'],
        properties: {
          alsoUnfollow: { type: 'boolean' },
          confirmLastAdmin: { type: 'boolean' },
        },
      },
    },
  }, async (request, reply) => {
    const { slug } = request.params as { slug: string };
    const body = (request.body ?? {}) as { alsoUnfollow?: boolean; confirmLastAdmin?: boolean };
    const code = body.alsoUnfollow === true ? 204 : 200;
    const result = await fastify.store.transact(
      buildTransactionOptions({
        request,
        action: 'project-membership.leave',
        subjectType: 'project-membership',
        subjectSlug: `${slug}/${request.session.person?.slug ?? 'anon'}`,
        responseCode: code,
      }),
      async (tx) => fastify.services.projectMembershipsWrite.leave(tx, slug, body, request.session),
    );
    result.value.stateApply.apply(fastify.inMemoryState, fastify.fts);
    const m = result.value.membership;
    if (!m) return reply.code(204).send();
    return ok({ state: m.state, muted: m.muted === true, followedAt: m.followedAt });
  });

  const followShape = (m: ProjectMembership) => ({ state: m.state, muted: m.muted === true, followedAt: m.followedAt });
  const PROJECT_PARAMS = { type: 'object', properties: { slug: { type: 'string' } }, required: ['slug'] } as const;

  // POST /api/projects/:slug/follow — follow; any existing record is a 200 no-op
  fastify.post('/api/projects/:slug/follow', {
    schema: { tags: ['project-memberships'], summary: 'Follow the project', params: PROJECT_PARAMS },
  }, async (request, reply) => {
    const { slug } = request.params as { slug: string };
    const existing = fastify.services.projectMembershipsWrite.ownRecord(slug, request.session);
    if (existing) return ok(followShape(existing));
    const result = await fastify.store.transact(
      buildTransactionOptions({
        request,
        action: 'project-membership.follow',
        subjectType: 'project-membership',
        subjectSlug: `${slug}/${request.session.person!.slug}`,
        responseCode: 201,
      }),
      async (tx) => fastify.services.projectMembershipsWrite.follow(tx, slug, request.session),
    );
    result.value.stateApply.apply(fastify.inMemoryState, fastify.fts);
    reply.code(201);
    return ok(followShape(result.value.membership));
  });

  // DELETE /api/projects/:slug/follow — unfollow (followers only)
  fastify.delete('/api/projects/:slug/follow', {
    schema: { tags: ['project-memberships'], summary: 'Stop following the project', params: PROJECT_PARAMS },
  }, async (request, reply) => {
    const { slug } = request.params as { slug: string };
    const result = await fastify.store.transact(
      buildTransactionOptions({
        request,
        action: 'project-membership.unfollow',
        subjectType: 'project-membership',
        subjectSlug: `${slug}/${request.session.person?.slug ?? 'anon'}`,
        responseCode: 204,
      }),
      async (tx) => fastify.services.projectMembershipsWrite.unfollow(tx, slug, request.session),
    );
    result.value.stateApply.apply(fastify.inMemoryState, fastify.fts);
    return reply.code(204).send();
  });

  // PATCH /api/projects/:slug/follow — mute / unmute, in any state
  fastify.patch('/api/projects/:slug/follow', {
    schema: {
      tags: ['project-memberships'],
      summary: "Mute or unmute this project's follower email",
      params: PROJECT_PARAMS,
      body: { type: 'object', properties: { muted: { type: 'boolean' } } },
    },
  }, async (request) => {
    const { slug } = request.params as { slug: string };
    const { muted } = (request.body ?? {}) as { muted?: boolean };
    if (typeof muted !== 'boolean') throw new ApiValidationError('muted (boolean) is required', { muted: 'required' });
    const result = await fastify.store.transact(
      buildTransactionOptions({
        request,
        action: 'project-membership.update',
        subjectType: 'project-membership',
        subjectSlug: `${slug}/${request.session.person?.slug ?? 'anon'}`,
        responseCode: 200,
      }),
      async (tx) => fastify.services.projectMembershipsWrite.setMuted(tx, slug, muted, request.session),
    );
    result.value.stateApply.apply(fastify.inMemoryState, fastify.fts);
    return ok(followShape(result.value.membership));
  });
}
