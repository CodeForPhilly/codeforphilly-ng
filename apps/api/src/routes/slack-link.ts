/**
 * Slack account link routes — specs/api/slack-link.md.
 *
 *   POST   /api/account/slack-link/code — user (self): a one-time linking code
 *   DELETE /api/account/slack-link      — user (self): remove the link
 *   POST   /api/agent/slack-links       — agent:slack:link: redeem a code
 *
 * None of these writes a public commit: the link lives on the private
 * profile. The code and the Slack ids travel in request and response bodies,
 * which are never logged.
 */
import type { FastifyInstance } from 'fastify';

import { agentScopeCaller } from '../auth/caller.js';
import { requireSignedIn } from '../auth/require.js';
import { ok } from '../lib/response.js';

export async function slackLinkRoutes(fastify: FastifyInstance): Promise<void> {
  const links = () => fastify.services.slackLinks;

  fastify.post(
    '/api/account/slack-link/code',
    { schema: { tags: ['slack-link'], summary: 'Issue a one-time Slack linking code for the caller' } },
    async (request) => {
      const session = requireSignedIn(request.session);
      return ok(await links().issue(session.person!));
    },
  );

  fastify.delete(
    '/api/account/slack-link',
    { schema: { tags: ['slack-link'], summary: "Remove the caller's Slack link" } },
    async (request, reply) => {
      const session = requireSignedIn(request.session);
      await links().unlink(session.person!);
      return reply.code(204).send();
    },
  );

  fastify.post(
    '/api/agent/slack-links',
    {
      // Scope before body: a caller without the grant learns nothing from validation.
      preValidation: async (request) => {
        agentScopeCaller(request, 'slack:link');
      },
      schema: {
        tags: ['slack-link'],
        summary: 'Redeem a linking code for the Slack user who sent it (agent:slack:link)',
        body: {
          type: 'object',
          properties: {
            code: { type: 'string', maxLength: 32 },
            slackTeamId: { type: 'string', maxLength: 32 },
            slackUserId: { type: 'string', maxLength: 32 },
          },
          required: ['code', 'slackTeamId', 'slackUserId'],
          additionalProperties: false,
        },
      },
    },
    async (request) => {
      const caller = agentScopeCaller(request, 'slack:link');
      const body = request.body as { code: string; slackTeamId: string; slackUserId: string };
      return ok(await links().redeem(caller.agent.person, body));
    },
  );
}
