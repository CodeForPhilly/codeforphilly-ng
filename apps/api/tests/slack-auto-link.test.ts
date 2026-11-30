/**
 * The automatic Slack link (plans/slack-account-link.md, reopened;
 * specs/api/slack-link.md → Automatic link): email and handle must both
 * agree, guests, bots, deleted users and other workspaces never link, no
 * token means no attempt, Slack failures fail closed without failing the
 * request, the opt-out holds, re-verification removes a stale link and
 * refuses a decision, and the email never reaches a log or a response.
 * A fake directory stands in for Slack; nothing here touches the network.
 *
 * Every person, workspace and Slack id here is invented; addresses are example.org.
 */
import { Writable } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  FetchSlackDirectory,
  SlackApiError,
  SlackRateLimitedError,
  type SlackDirectory,
  type SlackDirectoryUser,
} from '../src/slack/directory.js';
import { FEED_ATTEMPTS_PER_REQUEST } from '../src/services/slack-auto-link.js';
import {
  bearer,
  createAgent,
  daysAgo,
  fid,
  minutesAgo,
  personRecord,
  privateProfile,
  startAgentTestEnv,
  type AgentTestEnv,
  type Rec,
} from './helpers/agent-fixtures.js';

const TEAM = 'TEXAMPLE01';
const P = {
  ada: 1, ben: 2, cal: 3, gina: 4, bot: 5, dee: 6, wes: 7, olly: 8, root: 9, cara: 10,
  a1: 21, a2: 22, a3: 23, a4: 24, a5: 25, a6: 26, a7: 27,
};
const T = '2026-05-01T00:00:00.000Z';
const email = (slug: string) => `${slug}@example.org`;
const user = (id: string, name: string, over: Partial<SlackDirectoryUser> = {}): SlackDirectoryUser => ({
  id, name, team_id: TEAM, deleted: false, is_bot: false, is_restricted: false, is_ultra_restricted: false, ...over,
});

class FakeDirectory implements SlackDirectory {
  readonly users = new Map<string, SlackDirectoryUser>();
  calls = 0;
  mode: 'ok' | 'error' | 'ratelimit' = 'ok';
  async lookupUserByEmail(address: string): Promise<SlackDirectoryUser | null> {
    this.calls += 1;
    if (this.mode === 'error') throw new SlackApiError('internal_error');
    if (this.mode === 'ratelimit') throw new SlackRateLimitedError(30);
    return this.users.get(address) ?? null;
  }
}

function fixtureDirectory(): FakeDirectory {
  const d = new FakeDirectory();
  d.users.set(email('ada'), user('UADA000001', 'ada'));
  d.users.set(email('ben'), user('UBEN000001', 'benny')); // email matches, handle differs
  d.users.set('someone-else@example.org', user('UCAL000001', 'cal')); // handle matches, not cal's email
  d.users.set(email('gina'), user('UGINA00001', 'gina', { is_restricted: true }));
  d.users.set(email('bot'), user('UBOT000001', 'bot', { is_bot: true }));
  d.users.set(email('dee'), user('UDEE000001', 'dee', { deleted: true }));
  d.users.set(email('wes'), user('UWES000001', 'wes', { team_id: 'TOTHER0001' }));
  d.users.set(email('olly'), user('UOLLY00001', 'olly'));
  for (let i = 1; i <= 7; i++) d.users.set(email(`a${i}`), user(`UA${i}00000${i}`, `a${i}`));
  return d;
}

let n = 1000;
const rec = (project: string, person: string, state: 'applicant' | 'member', over: Rec = {}): Rec => ({
  id: fid(n++), projectSlug: project, personSlug: person, state, isAdmin: false, muted: false, followedAt: T, createdAt: T, updatedAt: T,
  ...(state === 'member' ? { via: 'legacy', joinedAt: T } : {}), ...over,
});
const RECENT = minutesAgo(90);
const openApp = (): Rec => ({ application: { status: 'open', roleIds: [], offer: 'Glad to help.', submittedAt: RECENT, visibleAt: RECENT, notifiedAt: RECENT } });

function records(): Record<string, Rec[]> {
  n = 1000;
  return {
    people: Object.entries(P).map(([slug, k]) =>
      personRecord(k, slug, { slackSamlNameId: slug, ...(slug === 'root' ? { accountLevel: 'administrator' } : {}) }),
    ),
    projects: [
      { id: fid(50), slug: 'proj', title: 'Project Proj', stage: 'testing', featured: false, createdAt: T, updatedAt: T },
      { id: fid(51), slug: 'many', title: 'Many admins', stage: 'testing', featured: false, createdAt: T, updatedAt: T },
    ],
    'project-memberships': [
      rec('proj', 'ada', 'member', { isAdmin: true }),
      rec('proj', 'cara', 'applicant', openApp()),
      ...[1, 2, 3, 4, 5, 6, 7].map((i) => rec('many', `a${i}`, 'member', { isAdmin: true })),
      rec('many', 'ben', 'applicant', openApp()),
    ],
  };
}
const PROFILES = Object.entries(P).map(([slug, k]) =>
  privateProfile(fid(k), email(slug), slug === 'olly' ? { slackAutoLinkOptOutAt: T } : {}),
);

describe('automatic Slack link', () => {
  let env: AgentTestEnv;
  let dir: FakeDirectory;
  let logs: string[];
  const bodies: string[] = [];

  beforeEach(async () => {
    logs = [];
    const stream = new Writable({
      write(chunk: Buffer, _e, cb) {
        logs.push(chunk.toString('utf8'));
        cb();
      },
    });
    env = await startAgentTestEnv({ records: records(), profiles: PROFILES, env: { SLACK_TEAM_ID: TEAM }, logger: { level: 'trace', stream } });
    dir = fixtureDirectory();
    env.app.services.slackAutoLink.useDirectory(dir);
  });
  afterEach(async () => {
    // The email never reaches a log line or a response, whatever the test did.
    const all = logs.join('') + bodies.join('');
    for (const slug of Object.keys(P)) expect(all).not.toContain(email(slug));
    bodies.length = 0;
    await env.close();
  });

  const me = async (k: number) => {
    const res = await env.app.inject({ method: 'GET', url: '/api/auth/me', cookies: { cfp_session: await env.cookie(k, 'user') } });
    expect(res.statusCode).toBe(200);
    bodies.push(res.body);
    return res.json<{ data: { slack: { linked: boolean; via: string | null } } }>().data.slack;
  };
  const profile = (k: number) => env.app.store.private.peekProfile(fid(k));

  it('links when the email lookup finds a user whose handle equals slackSamlNameId', async () => {
    expect(await me(P.ada)).toMatchObject({ linked: true, via: 'auto' });
    expect(profile(P.ada)?.slack).toMatchObject({ teamId: TEAM, userId: 'UADA000001', via: 'auto' });
    expect(profile(P.ada)?.slack?.verifiedAt).toBeDefined();
    expect(env.app.store.private.findPersonIdBySlackUser(TEAM, 'UADA000001')).toBe(fid(P.ada));
    expect(bodies.join('')).not.toContain('UADA000001');
  });

  it('does not link on one fact alone, nor a guest, a bot, a deleted user or another workspace', async () => {
    for (const k of [P.ben, P.cal, P.gina, P.bot, P.dee, P.wes]) {
      expect(await me(k)).toMatchObject({ linked: false });
      expect(profile(k)?.slack ?? null).toBeNull();
    }
    expect(dir.calls).toBe(6);
    // A no-match is cached: asking again does not call Slack.
    await me(P.ben);
    expect(dir.calls).toBe(6);
  });

  it('with no token configured, never asks Slack', async () => {
    env.app.services.slackAutoLink.useDirectory(null);
    expect(await me(P.ada)).toMatchObject({ linked: false });
    expect(dir.calls).toBe(0);
  });

  it('a Slack error or a rate limit fails closed without failing the request', async () => {
    dir.mode = 'error';
    expect(await me(P.ada)).toMatchObject({ linked: false });
    expect(dir.calls).toBe(1);
    await me(P.ada); // the error is cached for a while
    expect(dir.calls).toBe(1);

    dir.mode = 'ratelimit';
    expect(await me(P.a1)).toMatchObject({ linked: false });
    expect(dir.calls).toBe(2);
    // Backing off: nobody else's lookup goes out until Retry-After passes.
    dir.mode = 'ok';
    expect(await me(P.a2)).toMatchObject({ linked: false });
    expect(dir.calls).toBe(2);
  });

  it('respects the opt-out: a disconnected member is not re-linked, and can reconnect by code', async () => {
    expect(await me(P.olly)).toMatchObject({ linked: false });
    expect(dir.calls).toBe(0);

    expect(await me(P.ada)).toMatchObject({ linked: true, via: 'auto' });
    const del = await env.app.inject({ method: 'DELETE', url: '/api/account/slack-link', cookies: { cfp_session: await env.cookie(P.ada, 'user') } });
    expect(del.statusCode).toBe(204);
    expect(profile(P.ada)?.slackAutoLinkOptOutAt).toBeTruthy();
    const calls = dir.calls;
    expect(await me(P.ada)).toMatchObject({ linked: false });
    expect(dir.calls).toBe(calls);
    // The SAML sign-in trigger honours it too.
    env.app.services.slackAutoLink.scheduleAfterSignIn(fid(P.ada), 5);
    await new Promise((r) => setTimeout(r, 50));
    expect(profile(P.ada)?.slack ?? null).toBeNull();

    // Reconnecting on purpose, by code, clears the opt-out.
    const agent = await createAgent(env, await env.cookie(P.root, 'administrator'), { slug: 'example-bot', scopes: ['slack:link'] });
    const code = (await env.app.inject({ method: 'POST', url: '/api/account/slack-link/code', cookies: { cfp_session: await env.cookie(P.ada, 'user') } })).json<{ data: { code: string } }>().data.code;
    const redeem = await env.app.inject({ method: 'POST', url: '/api/agent/slack-links', ...bearer(agent.token), payload: { code, slackTeamId: TEAM, slackUserId: 'UADA000001' } });
    expect(redeem.statusCode, redeem.body).toBe(200);
    expect(profile(P.ada)?.slack).toMatchObject({ via: 'code' });
    expect(profile(P.ada)?.slackAutoLinkOptOutAt ?? null).toBeNull();
    expect(await me(P.ada)).toMatchObject({ linked: true, via: 'code' });
  });

  it('a Slack SAML sign-in schedules a check that links', async () => {
    env.app.services.slackAutoLink.scheduleAfterSignIn(fid(P.ada), 5);
    await new Promise((r) => setTimeout(r, 50));
    expect(profile(P.ada)?.slack).toMatchObject({ userId: 'UADA000001', via: 'auto' });
  });

  describe('the feed', () => {
    let token: string;
    beforeEach(async () => {
      token = (await createAgent(env, await env.cookie(P.root, 'administrator'), { slug: 'feed-bot', scopes: ['projects:applications:read'] })).token;
    });
    const feed = async () => {
      const res = await env.app.inject({ method: 'GET', url: '/api/agent/events', ...bearer(token) });
      expect(res.statusCode).toBe(200);
      bodies.push(res.body);
      return res.json<{ data: Array<{ project: { slug: string }; admins: Array<{ slug: string; slackUserId: string | null }> }> }>().data;
    };

    it('links admins it needs, at most a few per request', async () => {
      const first = await feed();
      expect(first.find((e) => e.project.slug === 'proj')!.admins).toEqual([{ slug: 'ada', fullName: 'Test ada', slackUserId: 'UADA000001' }]);
      const many = first.find((e) => e.project.slug === 'many')!.admins;
      expect(dir.calls).toBe(FEED_ATTEMPTS_PER_REQUEST);
      expect(many.filter((a) => a.slackUserId !== null)).toHaveLength(FEED_ATTEMPTS_PER_REQUEST - 1);
      // The next request picks up the rest.
      const second = await feed();
      expect(second.find((e) => e.project.slug === 'many')!.admins.every((a) => a.slackUserId !== null)).toBe(true);
    });

    it('stops carrying an automatic link unverified for 7 days when Slack cannot re-check it', async () => {
      await me(P.ada);
      const p = profile(P.ada)!;
      await env.app.store.private.putProfile({ ...p, slack: { ...p.slack!, verifiedAt: daysAgo(8) } });
      dir.mode = 'error';
      expect((await feed()).find((e) => e.project.slug === 'proj')!.admins[0]!.slackUserId).toBeNull();
      expect(profile(P.ada)?.slack).toBeTruthy(); // kept, just not used
    });
  });

  describe('re-verification before an on-behalf decision', () => {
    let token: string;
    beforeEach(async () => {
      token = (await createAgent(env, await env.cookie(P.root, 'administrator'), {
        slug: 'decide-bot', scopes: ['slack:link', 'projects:applications:read', 'projects:applications:decide'],
      })).token;
      expect(await me(P.ada)).toMatchObject({ linked: true, via: 'auto' });
    });
    const age = async (days: number) => {
      const p = profile(P.ada)!;
      await env.app.store.private.putProfile({ ...p, slack: { ...p.slack!, verifiedAt: daysAgo(days) } });
    };
    const decide = async () => {
      const res = await env.app.inject({
        method: 'POST', url: '/api/agent/applications/proj/cara/decision', ...bearer(token),
        payload: { decision: 'accept', onBehalfOf: { slackTeamId: TEAM, slackUserId: 'UADA000001' } },
      });
      bodies.push(res.body);
      return res;
    };

    it('a fresh automatic link decides without asking Slack', async () => {
      const calls = dir.calls;
      expect((await decide()).statusCode).toBe(200);
      expect(dir.calls).toBe(calls);
    });

    it('an old link that still matches is re-verified, then decides', async () => {
      await age(2);
      const res = await decide();
      expect(res.statusCode, res.body).toBe(200);
      expect(Date.parse(profile(P.ada)!.slack!.verifiedAt!)).toBeGreaterThan(Date.now() - 60_000);
    });

    it('an old link that no longer matches is removed and the decision refused not_project_admin', async () => {
      await age(2);
      dir.users.set(email('ada'), user('UADA000001', 'ada-renamed'));
      const res = await decide();
      expect(res.statusCode).toBe(403);
      expect(res.json<{ error: { code: string } }>().error.code).toBe('not_project_admin');
      expect(profile(P.ada)?.slack ?? null).toBeNull();
      expect(env.app.store.private.findPersonIdBySlackUser(TEAM, 'UADA000001')).toBeNull();
    });

    it('an old link Slack cannot re-check is refused, and kept', async () => {
      await age(2);
      dir.mode = 'error';
      const res = await decide();
      expect(res.statusCode).toBe(403);
      expect(res.json<{ error: { code: string } }>().error.code).toBe('not_project_admin');
      expect(profile(P.ada)?.slack).toBeTruthy();
    });
  });
});

describe('FetchSlackDirectory', () => {
  const respond = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    (async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })) as unknown as typeof fetch;

  it('posts the email with the token and returns the user', async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const fake = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify({ ok: true, user: { id: 'UX', name: 'x' } }), { status: 200 });
    }) as unknown as typeof fetch;
    const d = new FetchSlackDirectory('xoxb-test', fake);
    expect(await d.lookupUserByEmail('x@example.org')).toEqual({ id: 'UX', name: 'x' });
    expect(seen!.url).toBe('https://slack.com/api/users.lookupByEmail');
    expect((seen!.init.headers as Record<string, string>).authorization).toBe('Bearer xoxb-test');
    expect(String(seen!.init.body)).toBe('email=x%40example.org');
  });

  it('maps users_not_found to null, 429 and ratelimited to SlackRateLimitedError, anything else to SlackApiError', async () => {
    expect(await new FetchSlackDirectory('xoxb-t', respond(200, { ok: false, error: 'users_not_found' })).lookupUserByEmail('a@example.org')).toBeNull();
    await expect(new FetchSlackDirectory('xoxb-t', respond(429, {}, { 'retry-after': '12' })).lookupUserByEmail('a@example.org')).rejects.toMatchObject({ retryAfterSeconds: 12 });
    await expect(new FetchSlackDirectory('xoxb-t', respond(200, { ok: false, error: 'ratelimited' })).lookupUserByEmail('a@example.org')).rejects.toBeInstanceOf(SlackRateLimitedError);
    const err = await new FetchSlackDirectory('xoxb-t', respond(200, { ok: false, error: 'invalid_auth' })).lookupUserByEmail('a@example.org').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SlackApiError);
    expect(String((err as Error).message)).not.toContain('a@example.org');
    await expect(new FetchSlackDirectory('xoxb-t', respond(500, {})).lookupUserByEmail('a@example.org')).rejects.toBeInstanceOf(SlackApiError);
  });
});
