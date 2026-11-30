/**
 * Agent applications routes — specs/api/agent-applications.md.
 *
 *   GET  /api/agent/events — agent:projects:applications:read
 *   POST /api/agent/applications/:projectSlug/:personSlug/decision
 *        — agent:projects:applications:decide (with its two companions)
 *
 * The scope is checked before the query or body is validated, so a caller
 * without it learns nothing from a validation error. Signed-in people and
 * staff are anonymous here (401), like any caller without the grant.
 */
import type { FastifyInstance } from 'fastify';

import { agentScopeCaller } from '../auth/caller.js';
import { ApiValidationError } from '../lib/errors.js';
import { ok } from '../lib/response.js';
import type { AgentDecisionInput } from '../services/agent-decision.js';
import { buildTransactionOptions } from '../store/commit-meta.js';

const DECISION_FIELDS = new Set(['decision', 'onBehalfOf', 'role', 'fillRoleIds', 'note']);

export async function agentApplicationRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.get(
    '/api/agent/events',
    {
      preValidation: async (request) => {
        agentScopeCaller(request, 'projects:applications:read');
      },
      schema: {
        tags: ['agent-applications'],
        summary: 'Application events after a cursor (agent:projects:applications:read)',
        querystring: {
          type: 'object',
          properties: {
            after: { type: 'string', maxLength: 512 },
            limit: { type: 'integer', minimum: 1, maximum: 200 },
          },
          additionalProperties: false,
        },
      },
    },
    async (request) => {
      agentScopeCaller(request, 'projects:applications:read');
      const q = request.query as { after?: string; limit?: number };
      const { data, next } = await fastify.services.agentFeed.events(q);
      return { success: true, data, metadata: { timestamp: new Date().toISOString(), next } };
    },
  );

  fastify.post(
    '/api/agent/applications/:projectSlug/:personSlug/decision',
    {
      preValidation: async (request) => {
        agentScopeCaller(request, 'projects:applications:decide');
        // Refuse, rather than silently drop, anything the grant may not ask for
        // (isAdmin above all): the schema's additionalProperties would strip it.
        const body = request.body;
        if (body && typeof body === 'object' && !Array.isArray(body)) {
          const extra = Object.keys(body).filter((k) => !DECISION_FIELDS.has(k));
          if (extra.length > 0) {
            throw new ApiValidationError('Unknown fields', Object.fromEntries(extra.map((k) => [k, 'not allowed'])));
          }
        }
      },
      schema: {
        tags: ['agent-applications'],
        summary: "Record a project admin's accept or close of an open application (agent:projects:applications:decide)",
        params: {
          type: 'object',
          properties: { projectSlug: { type: 'string' }, personSlug: { type: 'string' } },
          required: ['projectSlug', 'personSlug'],
        },
        body: {
          type: 'object',
          properties: {
            decision: { type: 'string', enum: ['accept', 'close'] },
            onBehalfOf: {
              type: 'object',
              properties: {
                slackTeamId: { type: 'string', maxLength: 32 },
                slackUserId: { type: 'string', maxLength: 32 },
              },
              required: ['slackTeamId', 'slackUserId'],
              additionalProperties: false,
            },
            role: { type: ['string', 'null'] },
            fillRoleIds: { type: 'array', items: { type: 'string' } },
            note: { type: ['string', 'null'] },
          },
          required: ['decision', 'onBehalfOf'],
          // No isAdmin, no anything else: the grant accepts or closes, nothing more.
          additionalProperties: false,
        },
      },
    },
    async (request) => {
      const caller = agentScopeCaller(request, 'projects:applications:decide');
      const { projectSlug, personSlug } = request.params as { projectSlug: string; personSlug: string };
      const svc = fastify.services.agentDecisions;
      const input = svc.validate(request.body as Partial<AgentDecisionInput>);
      // Refuse early (before taking the lock), and name the admin for the commit;
      // decide() checks both again under the lock.
      svc.checkCap(caller.agent.person.slug, new Date());
      const { admin } = svc.resolveAdmin(projectSlug, input.onBehalfOf, { requireFresh: false });
      // An automatic link past its age is re-checked against Slack before the write
      // (slack-link.md → Re-verification); decide() refuses one that is still stale.
      await svc.refreshLink(admin);

      const accept = input.decision === 'accept';
      const result = await fastify.store.transact(
        buildTransactionOptions({
          request,
          session: caller.session,
          action: accept ? 'project-membership.accept' : 'project-membership.close',
          subjectType: 'project-membership',
          subjectSlug: `${projectSlug}/${personSlug}`,
          responseCode: 200,
          extraTrailers: { 'On-Behalf-Of': admin.slug, ...(accept ? {} : { 'Closed-By': 'admin' }) },
        }),
        async (tx) => svc.decide(tx, caller.agent, projectSlug, personSlug, input, admin.id),
        (value) => value.stateApply.apply(fastify.inMemoryState, fastify.fts),
      );
      const { membership: m, note, project, applicant } = result.value;
      svc.noteDecision(caller.agent.person.slug, m.id, new Date(m.application!.decidedAt!));

      // The applicant hears exactly as for a site decision; the admin gets a confirmation.
      void fastify.applicationNotices
        .toApplicant(m, accept ? 'accepted' : 'closed', note)
        .catch((err: unknown) => fastify.log.error({ err }, 'application decision email failed'));
      void fastify.applicationNotices
        .confirmAgentDecision(admin, project, applicant, accept ? 'accepted' : 'closed', caller.agent.person)
        .catch((err: unknown) => fastify.log.error({ err }, 'agent decision confirmation failed'));

      return ok({ state: m.state, decidedBy: { slug: admin.slug } });
    },
  );
}
