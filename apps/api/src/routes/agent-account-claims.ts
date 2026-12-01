/**
 * Agent account-claim feed — specs/api/account-claim.md → GET /api/agent/account-claims.
 *
 *   GET /api/agent/account-claims — agent:account-claims:read
 *
 * The pending claim requests, reduced to what an alert needs: which member,
 * which GitHub login, when. Never the evidence, the staff note, an address,
 * or anything from a private profile. As for /api/agent/events, the scope is
 * checked before anything else, and signed-in people and staff are anonymous
 * here (401), like any caller without the grant.
 */
import type { FastifyInstance } from 'fastify';

import { agentScopeCaller } from '../auth/caller.js';

export async function agentAccountClaimRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.get(
    '/api/agent/account-claims',
    {
      preValidation: async (request) => {
        agentScopeCaller(request, 'account-claims:read');
      },
      schema: {
        tags: ['account-claim'],
        summary: 'Pending account-claim requests, without their evidence (agent:account-claims:read)',
      },
    },
    async (request) => {
      agentScopeCaller(request, 'account-claims:read');
      const data = await fastify.services.accountClaim.agentQueueView();
      return { success: true, data, metadata: { timestamp: new Date().toISOString(), count: data.length } };
    },
  );
}
