/**
 * Agent applications routes — specs/api/agent-applications.md.
 *
 *   GET /api/agent/events — agent:projects:applications:read
 *
 * The scope is checked before the query or body is validated, so a caller
 * without it learns nothing from a validation error. Signed-in people and
 * staff are anonymous here (401), like any caller without the grant.
 */
import type { FastifyInstance } from 'fastify';

import { agentScopeCaller } from '../auth/caller.js';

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
}
