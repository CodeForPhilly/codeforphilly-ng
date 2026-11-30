/**
 * Following a project (plans/membership-follow.md): the follow / unfollow /
 * mute endpoints, the follower count, follower email for new updates and
 * needs with its cap, and follows in the moderation footprint.
 *
 * Every person here is invented; addresses are example.org.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mintSessionFor } from '../src/auth/issue.js';
import {
  JWT_KEY,
  createAgent,
  daysAgo,
  fid,
  personRecord,
  privateProfile,
  startAgentTestEnv,
  type AgentTestEnv,
  type Rec,
} from './helpers/agent-fixtures.js';

const P = { ada: 1, ben: 2, cal: 3, dee: 4, eve: 5, fay: 6, sam: 7, root: 8, quiet: 9 };
const T = '2026-05-01T00:00:00.000Z';

const rec = (n: number, person: string, state: 'follower' | 'applicant' | 'member', over: Rec = {}): Rec => ({
  id: fid(100 + n),
  projectSlug: 'proj',
  personSlug: person,
  state,
  isAdmin: false,
  muted: false,
  followedAt: T,
  createdAt: T,
  updatedAt: T,
  ...(state === 'member' ? { via: 'legacy', joinedAt: T } : {}),
  ...(state === 'applicant'
    ? { application: { status: 'open', roleIds: [], offer: 'Happy to help.', submittedAt: T, visibleAt: T } }
    : {}),
  ...over,
});

const RECORDS: Record<string, Rec[]> = {
  people: [
    personRecord(P.ada, 'ada'),
    personRecord(P.ben, 'ben'),
    personRecord(P.cal, 'cal'),
    personRecord(P.dee, 'dee'),
    personRecord(P.eve, 'eve'),
    personRecord(P.fay, 'fay', { deletedAt: daysAgo(1) }),
    personRecord(P.sam, 'sam', { accountLevel: 'staff' }),
    personRecord(P.root, 'root', { accountLevel: 'administrator' }),
    personRecord(P.quiet, 'quiet'),
  ],
  projects: [{ id: fid(50), slug: 'proj', title: 'Proj', stage: 'testing', featured: false, createdAt: T, updatedAt: T }],
  'project-memberships': [
    rec(1, 'ada', 'member', { isAdmin: true, role: 'Founder' }),
    rec(2, 'ben', 'member'),
    rec(3, 'cal', 'follower'),
    rec(4, 'dee', 'applicant'),
    rec(6, 'fay', 'follower'),
    rec(9, 'quiet', 'follower', { muted: true }),
  ],
};
const PROFILES = Object.entries(P).map(([slug, n]) => privateProfile(fid(n), `${slug}@example.org`));

type Level = 'user' | 'staff' | 'administrator';

describe('following a project', () => {
  let env: AgentTestEnv;

  beforeEach(async () => {
    env = await startAgentTestEnv({ records: RECORDS, profiles: PROFILES });
  });
  afterEach(async () => {
    await env.close();
  });

  const call = async (who: number | null, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: Rec, level: Level = 'user') =>
    env.app.inject({
      method,
      url,
      ...(who !== null ? { cookies: { cfp_session: await env.cookie(who, level) } } : {}),
      ...(payload !== undefined ? { payload } : {}),
    });
  const record = (person: string) => {
    const s = env.app.inMemoryState;
    for (const id of s.membershipsByPerson.get(person) ?? []) {
      const m = s.projectMemberships.get(id);
      if (m?.projectSlug === 'proj') return m;
    }
    return undefined;
  };
  const head = async () => (await env.git('rev-parse', 'HEAD')).trim();
  const lastAction = async () => (await env.git('log', '-1', '--format=%B')).match(/^Action: (.+)$/m)?.[1];
  const errCode = (res: { json: () => unknown }) => (res.json() as { error: { code: string } }).error.code;

  describe('follow and unfollow', () => {
    it('follow creates a follower record in its own commit; following again changes nothing', async () => {
      const res = await call(P.eve, 'POST', '/api/projects/proj/follow');
      expect(res.statusCode, res.body).toBe(201);
      expect(res.json<{ data: Rec }>().data).toMatchObject({ state: 'follower', muted: false });
      expect(record('eve')).toMatchObject({ state: 'follower', isAdmin: false });
      expect(await lastAction()).toBe('project-membership.follow');

      const before = await head();
      const again = await call(P.eve, 'POST', '/api/projects/proj/follow');
      expect(again.statusCode).toBe(200);
      expect(await head()).toBe(before);
    });

    it('a member or applicant following gets their record back unchanged, with no commit', async () => {
      const before = await head();
      for (const who of [P.ada, P.dee]) {
        const res = await call(who, 'POST', '/api/projects/proj/follow');
        expect(res.statusCode).toBe(200);
      }
      expect(await head()).toBe(before);
      expect(record('ada')).toMatchObject({ state: 'member', isAdmin: true });
    });

    it('unfollow deletes a follower record; applicants and members get 409 not_a_follower; no record is 404', async () => {
      const res = await call(P.cal, 'DELETE', '/api/projects/proj/follow');
      expect(res.statusCode).toBe(204);
      expect(record('cal')).toBeUndefined();
      expect(await lastAction()).toBe('project-membership.unfollow');
      for (const who of [P.dee, P.ben]) {
        const r = await call(who, 'DELETE', '/api/projects/proj/follow');
        expect(r.statusCode).toBe(409);
        expect(errCode(r)).toBe('not_a_follower');
      }
      expect((await call(P.eve, 'DELETE', '/api/projects/proj/follow')).statusCode).toBe(404);
    });

    it('anonymous callers get 401; an agent account is refused (422 agent_account)', async () => {
      expect((await call(null, 'POST', '/api/projects/proj/follow')).statusCode).toBe(401);
      const agent = await createAgent(env, await env.cookie(P.root, 'administrator'), { slug: 'helper-bot', scopes: ['moderation:read'] });
      const cookie = (await mintSessionFor(agent.personId, 'user', JWT_KEY)).accessToken;
      const res = await env.app.inject({ method: 'POST', url: '/api/projects/proj/follow', cookies: { cfp_session: cookie } });
      expect(res.statusCode).toBe(422);
      expect(errCode(res)).toBe('agent_account');
    });
  });

  describe('mute', () => {
    it('toggles muted in every state and nothing else', async () => {
      for (const [who, slug] of [[P.cal, 'cal'], [P.dee, 'dee'], [P.ada, 'ada']] as const) {
        const before = record(slug)!;
        const res = await call(who, 'PATCH', '/api/projects/proj/follow', { muted: true });
        expect(res.statusCode, res.body).toBe(200);
        const after = record(slug)!;
        expect(after.muted).toBe(true);
        const bare = (m: object) => Object.fromEntries(Object.entries(m).filter(([k, v]) => v != null && k !== 'muted' && k !== 'updatedAt'));
        expect(bare(after)).toEqual(bare(before));
        await call(who, 'PATCH', '/api/projects/proj/follow', { muted: false });
        expect(record(slug)!.muted).toBe(false);
      }
      expect((await call(P.eve, 'PATCH', '/api/projects/proj/follow', { muted: true })).statusCode).toBe(404);
    });
  });

  describe('follower count', () => {
    it('counts followers and applicants, leaves out a deactivated follower, and names no one', async () => {
      const data = (await call(null, 'GET', '/api/projects/proj')).json<{ data: Rec }>().data;
      // cal, dee, quiet; fay is deactivated.
      expect(data['followerCount']).toBe(3);
      expect(data['counts']).toMatchObject({ members: 2, followers: 3 });

      const responses = [
        (await call(null, 'GET', '/api/projects/proj')).body,
        (await call(null, 'GET', '/api/projects')).body,
        (await call(null, 'GET', '/api/people/ada')).body,
      ];
      for (const body of responses) {
        for (const slug of ['cal', 'dee', 'quiet', 'fay']) expect(body).not.toContain(`"${slug}"`);
      }

      await call(P.sam, 'POST', '/api/people/cal/deactivate', {}, 'staff');
      expect((await call(null, 'GET', '/api/projects/proj')).json<{ data: Rec }>().data['followerCount']).toBe(2);
      await call(P.sam, 'POST', '/api/people/cal/reactivate', {}, 'staff');
      expect((await call(null, 'GET', '/api/projects/proj')).json<{ data: Rec }>().data['followerCount']).toBe(3);
    });
  });

  describe('follower email', () => {
    it('a new update emails every follower, applicant and member but the poster and muted records', async () => {
      const spy = vi.spyOn(env.app.notifier, 'notifyProjectUpdate');
      const res = await call(P.ben, 'POST', '/api/projects/proj/updates', { body: 'We shipped the **map**.' });
      expect(res.statusCode, res.body).toBe(201);
      await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(3));
      const to = spy.mock.calls.map((c) => c[0].email).sort();
      // ada (member), cal (follower), dee (applicant); not ben (poster), quiet (muted), fay (deactivated).
      expect(to).toEqual(['ada@example.org', 'cal@example.org', 'dee@example.org']);
      expect(spy.mock.calls[0]![0]).toMatchObject({ projectSlug: 'proj', number: 1, excerpt: 'We shipped the map.' });
    });

    it('the fourth post in 24 hours sends nothing', async () => {
      const spy = vi.spyOn(env.app.notifier, 'notifyProjectUpdate');
      for (let i = 1; i <= 3; i++) {
        await call(P.ben, 'POST', '/api/projects/proj/updates', { body: `Update ${i}` });
        await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(3 * i));
      }
      const fourth = await call(P.ben, 'POST', '/api/projects/proj/updates', { body: 'Update 4' });
      expect(fourth.statusCode).toBe(201);
      await new Promise((r) => setTimeout(r, 200));
      expect(spy).toHaveBeenCalledTimes(9);
    });

    it('posting an open need sends the same follower email', async () => {
      const spy = vi.spyOn(env.app.notifier, 'notifyNewNeed');
      const res = await call(P.ada, 'POST', '/api/projects/proj/help-wanted', {
        title: 'Map designer',
        description: 'Help us draw the *routes*.',
      });
      expect(res.statusCode, res.body).toBe(201);
      await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(3));
      expect(spy.mock.calls.map((c) => c[0].email).sort()).toEqual(['ben@example.org', 'cal@example.org', 'dee@example.org']);
      expect(spy.mock.calls[0]![0]).toMatchObject({ title: 'Map designer', excerpt: 'Help us draw the routes.' });
    });
  });

  describe('moderation footprint', () => {
    it('counts follows on the roster row and lists them in the detail, never as footprint', async () => {
      const staff = { cookies: { cfp_session: await env.cookie(P.sam, 'staff') } };
      const list = await env.app.inject({ method: 'GET', url: '/api/admin/members?perPage=100', ...staff });
      expect(list.statusCode, list.body).toBe(200);
      const cal = list.json<{ data: Array<{ slug: string; footprint: Rec; signals: string[] }> }>().data.find((r) => r.slug === 'cal')!;
      expect(cal.footprint).toMatchObject({ memberships: 0, follows: 1 });
      expect(cal.signals).not.toContain('has-footprint');
      const detail = await env.app.inject({ method: 'GET', url: '/api/admin/members/cal', ...staff });
      expect(detail.json<{ data: { footprint: { follows: unknown[] } } }>().data.footprint.follows).toEqual([
        { project: { slug: 'proj', title: 'Proj' }, followedAt: T },
      ]);
    });
  });
});
