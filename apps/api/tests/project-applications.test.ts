/**
 * Applying to join a project (plans/membership-applications.md): apply,
 * accept and close with who may make each, the re-apply wait, the
 * site-wide limits, the new-account hold, the sweep, the emails, and
 * applications of deactivated applicants.
 *
 * Every person here is invented; addresses are example.org.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  daysAgo,
  fid,
  minutesAgo,
  personRecord,
  privateProfile,
  startAgentTestEnv,
  type AgentTestEnv,
  type Rec,
} from './helpers/agent-fixtures.js';

const P = {
  ada: 1, ben: 2, cal: 3, dee: 4, eve: 5, nina: 6, sam: 7, root: 8, bounce: 9, olly: 10,
  rex: 11, quinn: 12, hal: 13, zed: 14, yan: 15, xia: 16, old1: 17, old2: 18,
};
const ROLE = { open: fid(300), closed: fid(301), foreign: fid(302) };
const T = '2026-05-01T00:00:00.000Z';
const RECENT = minutesAgo(90);
const NOTE = 'We are full on frontend this season, sorry.';
const OFFER = 'I have built two React apps and have about four hours a week.';

let n = 1000;
const rec = (project: string, person: string, state: 'follower' | 'applicant' | 'member', over: Rec = {}): Rec => ({
  id: fid(n++),
  projectSlug: project,
  personSlug: person,
  state,
  isAdmin: false,
  muted: false,
  followedAt: T,
  createdAt: T,
  updatedAt: T,
  ...(state === 'member' ? { via: 'legacy', joinedAt: T } : {}),
  ...over,
});
const openApp = (over: Rec = {}): Rec => ({
  application: { status: 'open', roleIds: [], offer: 'Glad to help.', submittedAt: RECENT, visibleAt: RECENT, notifiedAt: RECENT, ...over },
});
const closedApp = (closedBy: 'admin' | 'applicant', closedAt: string): Rec => ({
  application: {
    status: 'closed', roleIds: [], offer: 'Earlier offer.', submittedAt: closedAt, visibleAt: closedAt,
    closedBy, closedAt, ...(closedBy === 'admin' ? { decidedById: fid(P.ada), decidedAt: closedAt, decidedVia: 'site' } : {}),
  },
});
const project = (k: number, slug: string): Rec => ({
  id: fid(50 + k), slug, title: `Project ${slug}`, stage: 'testing', featured: false, chatChannel: slug, createdAt: T, updatedAt: T,
});

function records(): Record<string, Rec[]> {
  n = 1000;
  const people = Object.entries(P).map(([slug, k]) =>
    personRecord(k, slug, {
      ...(slug === 'nina' ? { createdAt: minutesAgo(30) } : {}),
      ...(slug === 'sam' ? { accountLevel: 'staff' } : {}),
      ...(slug === 'root' ? { accountLevel: 'administrator' } : {}),
      ...(slug === 'olly' ? { deletedAt: daysAgo(3) } : {}),
      ...(slug === 'ben' ? { githubUserId: 4242, githubLogin: 'ben-gh' } : {}),
    }),
  );
  const others = ['p1', 'p2', 'p3', 'p4', 'p5'];
  return {
    people,
    projects: [project(0, 'proj'), project(1, 'orphan'), ...others.map((s, i) => project(2 + i, s))],
    'help-wanted-roles': [
      { id: ROLE.open, projectSlug: 'proj', postedById: fid(P.ada), title: 'Frontend dev', description: 'React.', status: 'open', createdAt: T, updatedAt: T },
      { id: ROLE.closed, projectSlug: 'proj', postedById: fid(P.ada), title: 'Old need', description: 'Done.', status: 'closed', closedAt: T, createdAt: T, updatedAt: T },
      { id: ROLE.foreign, projectSlug: 'p1', postedById: fid(P.ada), title: 'Elsewhere', description: 'Not here.', status: 'open', createdAt: T, updatedAt: T },
    ],
    'project-memberships': [
      rec('proj', 'ada', 'member', { isAdmin: true, role: 'Founder' }),
      rec('proj', 'bounce', 'member', { isAdmin: true }),
      rec('proj', 'ben', 'member'),
      rec('proj', 'cal', 'follower'),
      rec('proj', 'dee', 'applicant', openApp({ roleIds: [ROLE.open] })),
      rec('proj', 'hal', 'applicant', openApp()),
      rec('proj', 'zed', 'follower', closedApp('admin', daysAgo(10))),
      rec('proj', 'yan', 'follower', closedApp('admin', daysAgo(31))),
      rec('proj', 'xia', 'follower', closedApp('applicant', daysAgo(1))),
      rec('proj', 'old1', 'applicant', openApp({ visibleAt: daysAgo(15), submittedAt: daysAgo(15), notifiedAt: daysAgo(15) })),
      rec('proj', 'old2', 'applicant', openApp({ visibleAt: daysAgo(31), submittedAt: daysAgo(31), notifiedAt: daysAgo(31), remindedAt: daysAgo(17) })),
      rec('orphan', 'olly', 'member', { isAdmin: true }),
      ...others.map((s) => rec(s, 'ada', 'member', { isAdmin: true })),
      ...['p1', 'p2', 'p3'].map((s) => rec(s, 'rex', 'applicant', openApp({ submittedAt: daysAgo(3), visibleAt: daysAgo(3) }))),
      ...others.map((s) => rec(s, 'quinn', 'follower', closedApp('applicant', minutesAgo(60)))),
    ],
  };
}

const PROFILES = Object.entries(P).map(([slug, k]) =>
  privateProfile(fid(k), `${slug}@example.org`, slug === 'bounce'
    ? { emailBounce: { type: 'HardBounce', bouncedAt: T, inactive: true } }
    : {}),
);

type Level = 'user' | 'staff' | 'administrator';

describe('project applications', () => {
  let env: AgentTestEnv;

  beforeEach(async () => {
    env = await startAgentTestEnv({ records: records(), profiles: PROFILES });
    // hal is deactivated after seeding so their open application exists first.
    env.app.inMemoryState.people.set(fid(P.hal), { ...env.app.inMemoryState.people.get(fid(P.hal))!, deletedAt: daysAgo(1) });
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
  const record = (person: string, projectSlug = 'proj') => {
    const s = env.app.inMemoryState;
    for (const id of s.membershipsByPerson.get(person) ?? []) {
      const m = s.projectMemberships.get(id);
      if (m?.projectSlug === projectSlug) return m;
    }
    return undefined;
  };
  const head = async () => (await env.git('rev-parse', 'HEAD')).trim();
  const lastAction = async () => (await env.git('log', '-1', '--format=%B')).match(/^Action: (.+)$/m)?.[1];
  const errOf = (res: { json: () => unknown }) => (res.json() as { error: { code: string; details?: Rec } }).error;
  const apply = (who: number, payload: Rec, slug = 'proj') => call(who, 'POST', `/api/projects/${slug}/applications`, payload);

  describe('apply', () => {
    it('from no record: an open application, admins with a working address emailed at once', async () => {
      const spy = vi.spyOn(env.app.notifier, 'notifyNewApplication');
      const res = await apply(P.eve, { roleIds: [ROLE.open], offer: OFFER });
      expect(res.statusCode, res.body).toBe(201);
      expect(res.json<{ data: Rec }>().data).toMatchObject({
        state: 'applicant',
        application: { status: 'open', roles: [{ id: ROLE.open, title: 'Frontend dev', status: 'open' }], offer: OFFER },
      });
      const m = record('eve')!;
      expect(m.state).toBe('applicant');
      expect(m.application).toMatchObject({ status: 'open', notifiedAt: m.application!.submittedAt });
      expect(await lastAction()).toBe('project-membership.apply');
      // The commit message never quotes the offer.
      expect(await env.git('log', '-1', '--format=%B')).not.toContain('React apps');
      await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
      // bounce is an admin with a hard-bounced address: skipped, nobody else stands in.
      expect(spy.mock.calls[0]![0]).toMatchObject({
        email: 'ada@example.org', applicantSlug: 'eve', needs: ['Frontend dev'], offer: OFFER, reminder: false,
      });
    });

    it('from follower: the same record becomes an applicant', async () => {
      const before = record('cal')!;
      const res = await apply(P.cal, { offer: 'Docs and testing.' });
      expect(res.statusCode, res.body).toBe(201);
      expect(record('cal')).toMatchObject({ id: before.id, state: 'applicant', followedAt: before.followedAt });
    });

    it('refuses with the error each case names', async () => {
      const cases: Array<[number, Rec, number, string, string?]> = [
        [P.dee, { offer: 'Again' }, 409, 'application_open'],
        [P.ben, { offer: 'Me too' }, 409, 'already_member'],
        [P.eve, { offer: 'Hi' }, 409, 'no_active_admin', 'orphan'],
        [P.eve, { roleIds: [] }, 422, 'validation_failed'],
        [P.eve, { roleIds: [ROLE.closed] }, 422, 'validation_failed'],
        [P.eve, { roleIds: [ROLE.foreign] }, 422, 'validation_failed'],
        [P.eve, { offer: 'x'.repeat(1501) }, 422, 'validation_failed'],
      ];
      for (const [who, payload, status, code, slug] of cases) {
        const res = await apply(who, payload, slug);
        expect(res.statusCode, `${code}: ${res.body}`).toBe(status);
        expect(errOf(res).code).toBe(code);
      }
      expect((await call(null, 'POST', '/api/projects/proj/applications', { offer: 'x' })).statusCode).toBe(401);
    });

    it('the 4th open application site-wide and the 6th in 24 hours are 429', async () => {
      const rex = await apply(P.rex, { offer: 'One more' });
      expect(rex.statusCode, rex.body).toBe(429);
      expect(errOf(rex).code).toBe('rate_limited');
      const quinn = await apply(P.quinn, { offer: 'Sixth today' });
      expect(quinn.statusCode, quinn.body).toBe(429);
    });
  });

  describe('re-apply limits', () => {
    it('an admin close starts a 30-day wait; an applicant or site close does not', async () => {
      const zed = await apply(P.zed, { offer: 'Trying again' });
      expect(zed.statusCode).toBe(409);
      expect(errOf(zed).code).toBe('reapply_too_soon');
      expect(errOf(zed).details?.['reapplyAfter']).toBe(
        new Date(Date.parse(record('zed')!.application!.closedAt!) + 30 * 86_400_000).toISOString(),
      );
      const page = (await call(P.zed, 'GET', '/api/projects/proj')).json<{ data: { viewer: Rec; permissions: Rec } }>().data;
      expect(page.viewer['reapplyAfter']).toBe(errOf(zed).details?.['reapplyAfter']);
      expect(page.permissions['canApply']).toBe(false);

      expect((await apply(P.yan, { offer: 'Month later' })).statusCode).toBe(201);
      expect((await apply(P.xia, { offer: 'Changed my mind back' })).statusCode).toBe(201);
    });

    it('the applicant closing their own application may apply again at once', async () => {
      const close = await call(P.dee, 'POST', '/api/projects/proj/applications/mine/close');
      expect(close.statusCode, close.body).toBe(200);
      expect(record('dee')).toMatchObject({ state: 'follower', application: { status: 'closed', closedBy: 'applicant' } });
      expect(record('dee')!.application!.decidedById ?? null).toBeNull();
      expect((await call(P.dee, 'POST', '/api/projects/proj/applications/mine/close')).statusCode).toBe(404);
      expect((await apply(P.dee, { offer: 'Back again' })).statusCode).toBe(201);
    });
  });

  describe('deciding', () => {
    it('accept makes a member via application, labelled by the first need, and emails the applicant', async () => {
      const spy = vi.spyOn(env.app.notifier, 'notifyApplicationDecision');
      const res = await call(P.ada, 'POST', '/api/projects/proj/applications/dee/accept', {});
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json<{ data: Rec }>().data).toMatchObject({ role: 'Frontend dev', via: 'application', isAdmin: false });
      expect(record('dee')).toMatchObject({
        state: 'member', via: 'application', role: 'Frontend dev',
        application: { status: 'accepted', decidedById: fid(P.ada), decidedVia: 'site' },
      });
      expect(await lastAction()).toBe('project-membership.accept');
      await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
      expect(spy.mock.calls[0]![0]).toMatchObject({ email: 'dee@example.org', outcome: 'accepted', chatChannel: 'proj' });
    });

    it('close keeps them following, records who closed it, and emails the note without storing it', async () => {
      const spy = vi.spyOn(env.app.notifier, 'notifyApplicationDecision');
      const logSpy = vi.spyOn(env.app.log, 'info');
      const res = await call(P.ada, 'POST', '/api/projects/proj/applications/dee/close', { note: NOTE });
      expect(res.statusCode, res.body).toBe(200);
      expect(record('dee')).toMatchObject({
        state: 'follower',
        application: { status: 'closed', closedBy: 'admin', decidedById: fid(P.ada), decidedVia: 'site' },
      });
      await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
      expect(spy.mock.calls[0]![0]).toMatchObject({ email: 'dee@example.org', outcome: 'closed', note: NOTE });
      // The note is in no record, no commit and no log line.
      expect(await env.git('log', '-p', '--format=%B')).not.toContain('full on frontend');
      expect(JSON.stringify(record('dee'))).not.toContain('full on frontend');
      // Fastify's own request lines carry the raw request to pino, whose serializers keep only
      // method, URL and host; every line the app writes itself must leave the note out.
      const ours = logSpy.mock.calls.filter((c) => !['incoming request', 'request completed'].includes(String(c[1])));
      expect(JSON.stringify(ours)).not.toContain('full on frontend');
      // Now in the re-apply wait.
      expect(errOf(await apply(P.dee, { offer: 'Please?' })).code).toBe('reapply_too_soon');
    });

    it('only project admins and staff decide; held, hidden or missing applications are 404', async () => {
      expect((await call(P.ben, 'POST', '/api/projects/proj/applications/dee/accept', {})).statusCode).toBe(403);
      expect((await call(P.ada, 'POST', '/api/projects/proj/applications/dee/close', { note: 'x'.repeat(1001) })).statusCode).toBe(422);
      expect((await call(P.sam, 'POST', '/api/projects/proj/applications/dee/close', {}, 'staff')).statusCode).toBe(200);
      expect((await call(P.ada, 'POST', '/api/projects/proj/applications/hal/accept', {})).statusCode).toBe(404);
      expect((await call(P.ada, 'POST', '/api/projects/proj/applications/cal/accept', {})).statusCode).toBe(404);
      expect((await call(P.ada, 'POST', '/api/projects/proj/applications/dee/close', {})).statusCode).toBe(404);
    });
  });

  describe('the Applications list', () => {
    it('admins and staff see it, a member gets 403; facts only, newest first', async () => {
      expect((await call(P.ben, 'GET', '/api/projects/proj/applications')).statusCode).toBe(403);
      expect((await call(P.sam, 'GET', '/api/projects/proj/applications', undefined, 'staff')).statusCode).toBe(200);
      const res = await call(P.ada, 'GET', '/api/projects/proj/applications');
      expect(res.statusCode, res.body).toBe(200);
      const body = res.json<{ data: Array<{ person: { slug: string }; applicant: Rec; application: Rec }>; metadata: { counts: Rec } }>();
      // dee (visible), old1, old2; hal is deactivated and hidden.
      expect(body.data.map((d) => d.person.slug)).toEqual(['dee', 'old1', 'old2']);
      expect(body.data[0]!.applicant).toEqual({ accountCreatedAt: expect.any(String), hasGitHubLink: false, memberOf: [] });
      expect(body.metadata.counts).toMatchObject({ open: 3 });
      expect(JSON.stringify(body)).not.toMatch(/spam|verdict|email/i);
      const closed = (await call(P.ada, 'GET', '/api/projects/proj/applications?status=closed')).json<{ data: Array<{ person: { slug: string } }> }>();
      expect(closed.data.map((d) => d.person.slug).sort()).toEqual(['xia', 'yan', 'zed']);
      const page = (await call(P.ada, 'GET', '/api/projects/proj')).json<{ data: { counts: Rec; permissions: Rec } }>().data;
      expect(page.counts['openApplications']).toBe(3);
      expect(page.permissions['canReviewApplications']).toBe(true);
      expect((await call(P.ben, 'GET', '/api/projects/proj')).json<{ data: { counts: Rec } }>().data.counts['openApplications']).toBeNull();
    });

    it("a deactivated applicant's application is hidden and comes back unchanged on reactivation; purge deletes it", async () => {
      const hal = record('hal')!;
      await call(P.sam, 'POST', '/api/people/hal/reactivate', {}, 'staff');
      const list = (await call(P.ada, 'GET', '/api/projects/proj/applications')).json<{ data: Array<{ person: { slug: string } }> }>();
      expect(list.data.map((d) => d.person.slug)).toContain('hal');
      expect(record('hal')).toEqual(hal);
      const purge = await call(P.root, 'POST', '/api/people/hal/purge', { confirm: 'hal' }, 'administrator');
      expect([200, 204]).toContain(purge.statusCode);
      expect(record('hal')).toBeUndefined();
    });
  });

  describe('new-account hold and the sweep', () => {
    it('holds a new account: recorded, not listed, not emailed, until the sweep at visibleAt notifies once', async () => {
      const spy = vi.spyOn(env.app.notifier, 'notifyNewApplication');
      const res = await apply(P.nina, { offer: 'New here!' });
      expect(res.statusCode, res.body).toBe(201);
      const m = record('nina')!;
      const visibleAt = Date.parse(m.application!.visibleAt);
      expect(visibleAt).toBe(Date.parse(env.app.inMemoryState.people.get(fid(P.nina))!.createdAt) + 86_400_000);
      expect(m.application!.notifiedAt ?? null).toBeNull();
      const list = (await call(P.ada, 'GET', '/api/projects/proj/applications')).json<{ data: Array<{ person: { slug: string } }> }>();
      expect(list.data.map((d) => d.person.slug)).not.toContain('nina');

      await env.app.applicationSweep.sweep(new Date());
      expect(spy.mock.calls.filter((c) => c[0].applicantSlug === 'nina')).toHaveLength(0);

      const later = new Date(visibleAt + 60_000);
      await env.app.applicationSweep.sweep(later);
      expect(spy.mock.calls.filter((c) => c[0].applicantSlug === 'nina' && !c[0].reminder)).toHaveLength(1);
      expect(record('nina')!.application!.notifiedAt).toBe(later.toISOString());
      await env.app.applicationSweep.sweep(new Date(visibleAt + 120_000));
      expect(spy.mock.calls.filter((c) => c[0].applicantSlug === 'nina' && !c[0].reminder)).toHaveLength(1);
    });

    it('reminds once at 14 days and closes at 30 in one cfp-api commit; a second run does nothing', async () => {
      const notice = vi.spyOn(env.app.notifier, 'notifyNewApplication');
      const decision = vi.spyOn(env.app.notifier, 'notifyApplicationDecision');
      const before = await head();
      const result = await env.app.applicationSweep.sweep(new Date());
      expect(result).toMatchObject({ closed: 1, reminded: 1 });
      const log = (await env.git('log', '--format=%an|%s', `${before}..HEAD`)).trim().split('\n');
      expect(log).toHaveLength(2);
      expect(log.every((l) => l.startsWith('cfp-api|'))).toBe(true);
      expect(record('old2')).toMatchObject({ state: 'follower', application: { status: 'closed', closedBy: 'site' } });
      expect(record('old1')!.application!.remindedAt).toBeTruthy();
      expect(notice.mock.calls.filter((c) => c[0].reminder).map((c) => c[0].applicantSlug)).toEqual(['old1']);
      expect(decision.mock.calls.map((c) => [c[0].email, c[0].outcome])).toEqual([['old2@example.org', 'closed-for-age']]);

      const after = await head();
      const again = await env.app.applicationSweep.sweep(new Date());
      expect(again).toEqual({ notified: 0, reminded: 0, closed: 0 });
      expect(await head()).toBe(after);
      // After a close for age, they may apply again at once.
      expect((await apply(P.old2, { offer: 'Still keen' })).statusCode).toBe(201);
    });
  });

  describe('no active admin', () => {
    it('a project whose only admin is deactivated says so and offers no Apply', async () => {
      const page = (await call(P.eve, 'GET', '/api/projects/orphan')).json<{ data: { hasActiveAdmin: boolean; permissions: Rec } }>().data;
      expect(page.hasActiveAdmin).toBe(false);
      expect(page.permissions['canApply']).toBe(false);
      expect(page.permissions['canFollow']).toBe(true);
      const ok = (await call(P.eve, 'GET', '/api/projects/proj')).json<{ data: { hasActiveAdmin: boolean; permissions: Rec } }>().data;
      expect(ok.hasActiveAdmin).toBe(true);
      expect(ok.permissions['canApply']).toBe(true);
    });
  });

  describe('moderation footprint', () => {
    it('lists applications in the detail and counts them as footprint', async () => {
      const staff = { cookies: { cfp_session: await env.cookie(P.sam, 'staff') } };
      const detail = await env.app.inject({ method: 'GET', url: '/api/admin/members/zed', ...staff });
      expect(detail.json<{ data: { footprint: { applications: unknown[] } } }>().data.footprint.applications).toEqual([
        expect.objectContaining({ project: { slug: 'proj', title: 'Project proj' }, status: 'closed', closedBy: 'admin' }),
      ]);
      const list = await env.app.inject({ method: 'GET', url: '/api/admin/members?perPage=100', ...staff });
      const row = list.json<{ data: Array<{ slug: string; footprint: Rec; signals: string[] }> }>().data.find((r) => r.slug === 'zed')!;
      expect(row.footprint['applications']).toBe(1);
      expect(row.signals).toContain('has-footprint');
    });
  });
});
