/**
 * Services plugin.
 *
 * Loads in-memory state from the public store, builds the FTS engine,
 * and decorates fastify with service instances that route handlers use.
 *
 * Depends on the store plugin (for fastify.store).
 */
import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import { loadInMemoryState } from '../store/memory/loader.js';
import { invalidateFacets } from '../store/memory/facets.js';
import { buildFtsEngine, type FtsEngine } from '../store/fts.js';
import type { InMemoryState } from '../store/memory/state.js';
import { ProjectService } from '../services/project.js';
import { PersonService } from '../services/person.js';
import { TagService } from '../services/tag.js';
import { ProjectUpdateService } from '../services/project-update.js';
import { ProjectBuzzService } from '../services/project-buzz.js';
import { BlogPostService } from '../services/blog-post.js';
import { HelpWantedService } from '../services/help-wanted.js';
import { EventService } from '../services/event.js';
import { EventWriteService } from '../services/event.write.js';
import { EventSeriesService, EventSeriesWriteService } from '../services/event-series.js';
import { ProjectWriteService } from '../services/project.write.js';
import { ProjectMembershipWriteService } from '../services/project-membership.write.js';
import { ProjectUpdateWriteService } from '../services/project-update.write.js';
import { ProjectBuzzWriteService } from '../services/project-buzz.write.js';
import { HelpWantedWriteService } from '../services/help-wanted.write.js';
import { PersonWriteService } from '../services/person.write.js';
import { TagWriteService } from '../services/tag.write.js';
import { GitHubAccountService } from '../services/github-account.js';
import { AccountClaimService } from '../services/account-claim.js';
import { ModerationService, ModerationWriteService } from '../services/moderation.js';
import { AgentService } from '../services/agents.js';
import { AgentPurgeService } from '../services/agent-purge.js';
import { SpamPurgeLogService, dataRepoWebUrl } from '../services/spam-purges.js';
import { probeGitHubUser } from '../auth/github-client.js';
import { LoggingNotifier, type Notifier } from '../notify/index.js';
import { EmailNotifier } from '../notify/email-notifier.js';
import { PostmarkTransport } from '../notify/postmark-transport.js';
import { ServerClient } from 'postmark';
import { FollowerMailer } from '../services/follower-mail.js';
import { ProjectApplicationService } from '../services/project-application.js';
import { ApplicationNotices } from '../services/application-notices.js';
import { SlackLinkService } from '../services/slack-link.js';
import { AgentFeedService } from '../services/agent-feed.js';
import { AgentDecisionService } from '../services/agent-decision.js';
import { SlackAutoLinkService } from '../services/slack-auto-link.js';
import { FetchSlackDirectory } from '../slack/directory.js';

declare module 'fastify' {
  interface FastifyInstance {
    services: {
      projects: ProjectService;
      people: PersonService;
      tags: TagService;
      projectUpdates: ProjectUpdateService;
      projectBuzz: ProjectBuzzService;
      blogPosts: BlogPostService;
      helpWanted: HelpWantedService;
      events: EventService;
      eventSeries: EventSeriesService;
      // Write services
      eventsWrite: EventWriteService;
      eventSeriesWrite: EventSeriesWriteService;
      projectsWrite: ProjectWriteService;
      projectMembershipsWrite: ProjectMembershipWriteService;
      applications: ProjectApplicationService;
      projectUpdatesWrite: ProjectUpdateWriteService;
      projectBuzzWrite: ProjectBuzzWriteService;
      helpWantedWrite: HelpWantedWriteService;
      peopleWrite: PersonWriteService;
      tagsWrite: TagWriteService;
      githubAccount: GitHubAccountService;
      accountClaim: AccountClaimService;
      moderation: ModerationService;
      moderationWrite: ModerationWriteService;
      agents: AgentService;
      agentPurge: AgentPurgeService;
      spamPurges: SpamPurgeLogService;
      slackLinks: SlackLinkService;
      agentFeed: AgentFeedService;
      agentDecisions: AgentDecisionService;
      slackAutoLink: SlackAutoLinkService;
    };
    /** Shared in-memory state — write routes call StateApply.apply against this. */
    inMemoryState: InMemoryState;
    fts: FtsEngine;
    notifier: Notifier;
    /** Follower email for new updates and needs, with the per-project cap. */
    followerMailer: FollowerMailer;
    /** Application email to admins and applicants. */
    applicationNotices: ApplicationNotices;
  }
}

async function servicesPlugin(fastify: FastifyInstance): Promise<void> {
  const publicStore = fastify.store.public;
  const state = await loadInMemoryState(publicStore);
  // Reset module-level facet cache so a fresh boot reflects current state
  // (relevant in tests where multiple buildApp() runs share the module).
  invalidateFacets();
  const fts = buildFtsEngine(state);
  // Email notifier when POSTMARK_SERVER_TOKEN is configured; otherwise fall
  // back to the no-op LoggingNotifier so tests + dev runs work without a
  // real token.
  // Slack DM is deferred (#95) — when it lands it'll compose alongside email
  // here or via a CompoundNotifier wrapper.
  const notifier: Notifier = fastify.config.POSTMARK_SERVER_TOKEN
    ? new EmailNotifier({
        transport: new PostmarkTransport({
          client: new ServerClient(fastify.config.POSTMARK_SERVER_TOKEN),
          messageStream: fastify.config.POSTMARK_MESSAGE_STREAM,
        }),
        fromAddress: fastify.config.CFP_NOTIFICATION_FROM,
        siteHost: fastify.config.CFP_SITE_HOST,
        logger: fastify.log,
      })
    : new LoggingNotifier(fastify.log);

  fastify.decorate('inMemoryState', state);
  fastify.decorate('fts', fts);
  fastify.decorate('notifier', notifier);
  // Reads fastify.notifier per send, so a test spy on the notifier sees it.
  fastify.decorate(
    'followerMailer',
    new FollowerMailer({
      state,
      privateStore: fastify.store.private,
      get notifier() {
        return fastify.notifier;
      },
      log: fastify.log,
    }),
  );

  fastify.decorate(
    'applicationNotices',
    new ApplicationNotices({
      state,
      privateStore: fastify.store.private,
      get notifier() {
        return fastify.notifier;
      },
      log: fastify.log,
    }),
  );

  const githubAccount = new GitHubAccountService(state);
  const applications = new ProjectApplicationService(state, fastify.store.private);
  // The automatic Slack link (slack-link.md → Automatic link): off without the site's own token.
  const slackAutoLink = new SlackAutoLinkService(state, fastify.store.private, {
    teamId: fastify.config.SLACK_TEAM_ID,
    directory: fastify.config.SLACK_BOT_TOKEN ? new FetchSlackDirectory(fastify.config.SLACK_BOT_TOKEN) : null,
    log: fastify.log,
  });
  fastify.addHook('onClose', async () => slackAutoLink.close());
  fastify.decorate('services', {
    projects: new ProjectService(state, fts, fastify.store.private),
    people: new PersonService(state, fts, fastify.store.private),
    tags: new TagService(state),
    projectUpdates: new ProjectUpdateService(state),
    projectBuzz: new ProjectBuzzService(state),
    blogPosts: new BlogPostService(state),
    helpWanted: new HelpWantedService(state, fts, fastify.store.private),
    events: new EventService(state),
    eventSeries: new EventSeriesService(state),
    eventsWrite: new EventWriteService(state),
    eventSeriesWrite: new EventSeriesWriteService(state),
    projectsWrite: new ProjectWriteService(state),
    projectMembershipsWrite: new ProjectMembershipWriteService(state),
    applications,
    projectUpdatesWrite: new ProjectUpdateWriteService(state),
    projectBuzzWrite: new ProjectBuzzWriteService(state),
    helpWantedWrite: new HelpWantedWriteService(state),
    peopleWrite: new PersonWriteService(state, fastify.store.private),
    tagsWrite: new TagWriteService(state),
    githubAccount,
    accountClaim: new AccountClaimService(state, fastify.store.private, githubAccount),
    moderation: new ModerationService(
      state,
      fastify.store.private,
      (personId) => {
        // Session facts from session metadata; the auth plugin decorates it
        // after this one registers, so resolve lazily per call.
        let latest: string | null = null;
        let count = 0;
        for (const m of fastify.sessionMetadata?.getAll(personId) ?? []) {
          count += 1;
          if (!latest || m.issuedAt > latest) latest = m.issuedAt;
        }
        return { lastLoginAt: latest, count };
      },
      {
        log: fastify.log,
        // The roster re-checks linked GitHub accounts against the API using the
        // OAuth app's client credentials; without them the probe is simply off.
        ...(fastify.config.GITHUB_OAUTH_CLIENT_ID && fastify.config.GITHUB_OAUTH_CLIENT_SECRET
          ? {
              probe: (githubUserId: number) =>
                probeGitHubUser(
                  githubUserId,
                  fastify.config.GITHUB_OAUTH_CLIENT_ID as string,
                  fastify.config.GITHUB_OAUTH_CLIENT_SECRET as string,
                ),
            }
          : {}),
      },
    ),
    moderationWrite: new ModerationWriteService(state),
    agents: new AgentService(state, fastify.store.private),
    agentPurge: new AgentPurgeService(state, fastify.store.private),
    spamPurges: new SpamPurgeLogService(state, {
      webUrl: dataRepoWebUrl(fastify.config.CFP_DATA_REMOTE),
      branch: fastify.config.CFP_DATA_BRANCH ?? 'published',
    }),
    slackLinks: new SlackLinkService(state, fastify.store.private, {
      teamId: fastify.config.SLACK_TEAM_ID,
      botDmUrl: fastify.config.SLACK_OPS_BOT_DM_URL,
    }),
    agentFeed: new AgentFeedService(state, fastify.store.private, { teamId: fastify.config.SLACK_TEAM_ID, autoLink: slackAutoLink }),
    agentDecisions: new AgentDecisionService(state, fastify.store.private, applications, {
      teamId: fastify.config.SLACK_TEAM_ID,
      autoLink: slackAutoLink,
    }),
    slackAutoLink,
  });
}

export default fp(servicesPlugin, {
  name: 'services',
  fastify: '5.x',
  dependencies: ['store'],
});
