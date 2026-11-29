/**
 * Project admins and the membership record (plans/membership-admins.md):
 * the add / promote / demote / update / remove / leave transitions of
 * specs/behaviors/project-membership.md, who may make each one, the
 * last-admin rule, the retired endpoints, and the members-only read shapes.
 *
 * Every person here is invented; addresses are example.org.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createAgent,
  daysAgo,
  fid,
  personRecord,
  privateProfile,
  startAgentTestEnv,
  type AgentTestEnv,
  type Rec,
} from './helpers/agent-fixtures.js';

const P = { ada: 1, ben: 2, cal: 3, dee: 4, eve: 5, sam: 6, root: 7, gone: 8 };
const T = '2026-05-01T00:00:00.000Z';

const member = (n: number, person: string, over: Rec = {}): Rec => ({
  id: fid(100 + n),
  projectSlug: 'proj',
  personSlug: person,
  state: 'member',
  isAdmin: false,
  via: 'legacy',
  followedAt: T,
  joinedAt: T,
  createdAt: T,
  updatedAt: T,
  ...over,
});

const RECORDS: Record<string, Rec[]> = {
  people: [
    personRecord(P.ada, 'ada'),
    personRecord(P.ben, 'ben'),
    personRecord(P.cal, 'cal'),
    personRecord(P.dee, 'dee'),
    personRecord(P.eve, 'eve'),
    personRecord(P.sam, 'sam', { accountLevel: 'staff' }),
    personRecord(P.root, 'root', { accountLevel: 'administrator' }),
    personRecord(P.gone, 'gone', { deletedAt: daysAgo(1) }),
  ],
  projects: [{ id: fid(50), slug: 'proj', title: 'Proj', stage: 'testing', featured: false, createdAt: T, updatedAt: T }],
  'project-memberships': [
    member(1, 'ada', { isAdmin: true, role: 'Founder' }),
    member(2, 'ben', { role: 'Designer' }),
    { id: fid(103), projectSlug: 'proj', personSlug: 'cal', state: 'follower', muted: true, followedAt: daysAgo(5), createdAt: daysAgo(5), updatedAt: daysAgo(5) },
    {
      id: fid(104),
      projectSlug: 'proj',
      personSlug: 'dee',
      state: 'applicant',
      followedAt: T,
      application: { status: 'open', roleIds: [], offer: 'I can help with maps.', submittedAt: T, visibleAt: T },
      createdAt: T,
      updatedAt: T,
    },
  ],
};

const PROFILES = [
  privateProfile(fid(P.ada), 'ada@example.org'),
  privateProfile(fid(P.ben), 'ben@example.org'),
  privateProfile(fid(P.cal), 'cal@example.org'),
  privateProfile(fid(P.eve), 'eve@example.org'),
];

type Level = 'user' | 'staff' | 'administrator';

describe('project membership: admins and the membership record', () => {
  let env: AgentTestEnv;

  beforeEach(async () => {
    env = await startAgentTestEnv({ records: RECORDS, profiles: PROFILES });
  });
  afterEach(async () => {
    await env.close();
  });

  const call = async (
    who: number | null,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    payload?: Rec,
    level: Level = 'user',
  ) =>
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
  const lastAction = async () => (await env.git('log', '-1', '--format=%B')).match(/^Action: (.+)$/m)?.[1];
  const errCode = (res: { json: () => unknown }) => (res.json() as { error: { code: string } }).error.code;

  describe('add', () => {
    it('a project admin adds a person with no record; they get one notice email', async () => {
      const spy = vi.spyOn(env.app.notifier, 'notifyMemberAdded');
      const res = await call(P.ada, 'POST', '/api/projects/proj/members', { personSlug: 'eve', role: 'Mapper' });
      expect(res.statusCode, res.body).toBe(201);
      expect(res.json<{ data: Rec }>().data).toMatchObject({ role: 'Mapper', isAdmin: false, via: 'added' });
      expect(record('eve')).toMatchObject({ state: 'member', via: 'added', role: 'Mapper' });
      expect(await lastAction()).toBe('project-membership.add');
      await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
      expect(spy.mock.calls[0]![0]).toMatchObject({ email: 'eve@example.org', projectSlug: 'proj', addedByName: 'Test ada' });
      // No address is written to any record or commit.
      expect(await env.git('log', '-p', '--format=%B%n%an <%ae>')).not.toContain('@example.org');
    });

    it('adds a follower, keeping the record and when they followed', async () => {
      const res = await call(P.ada, 'POST', '/api/projects/proj/members', { personSlug: 'cal', isAdmin: true });
      expect(res.statusCode, res.body).toBe(201);
      expect(record('cal')).toMatchObject({ id: fid(103), state: 'member', isAdmin: true, via: 'added', muted: true });
      expect(record('cal')!.followedAt).toBe(RECORDS['project-memberships']![2]!['followedAt']);
    });

    it('adds an applicant, resolving their application as accepted by the caller', async () => {
      const res = await call(P.ada, 'POST', '/api/projects/proj/members', { personSlug: 'dee' });
      expect(res.statusCode, res.body).toBe(201);
      const m = record('dee')!;
      expect(m).toMatchObject({ state: 'member', via: 'added' });
      expect(m.application).toMatchObject({ status: 'accepted', decidedById: fid(P.ada), decidedVia: 'site', offer: 'I can help with maps.' });
    });

    it('staff may add; a plain member gets 403; a member again is 409 already_member', async () => {
      expect((await call(P.sam, 'POST', '/api/projects/proj/members', { personSlug: 'eve' }, 'staff')).statusCode).toBe(201);
      expect((await call(P.ben, 'POST', '/api/projects/proj/members', { personSlug: 'cal' })).statusCode).toBe(403);
      const again = await call(P.ada, 'POST', '/api/projects/proj/members', { personSlug: 'ben' });
      expect(again.statusCode).toBe(409);
      expect(errCode(again)).toBe('already_member');
    });

    it('a deactivated person is absent (404); an agent account is refused (422 agent_account)', async () => {
      expect((await call(P.ada, 'POST', '/api/projects/proj/members', { personSlug: 'gone' })).statusCode).toBe(404);
      await createAgent(env, await env.cookie(P.root, 'administrator'), { slug: 'helper-bot', scopes: ['moderation:read'] });
      const res = await call(P.ada, 'POST', '/api/projects/proj/members', { personSlug: 'helper-bot' });
      expect(res.statusCode).toBe(422);
      expect(errCode(res)).toBe('agent_account');
    });
  });

  describe('promote, demote, update', () => {
    it('names each transition in the commit and changes only what it says', async () => {
      let res = await call(P.ada, 'PATCH', '/api/projects/proj/members/ben', { isAdmin: true });
      expect(res.statusCode, res.body).toBe(200);
      expect(await lastAction()).toBe('project-membership.promote');
      expect(record('ben')).toMatchObject({ isAdmin: true, role: 'Designer' });

      res = await call(P.ben, 'PATCH', '/api/projects/proj/members/ada', { isAdmin: false });
      expect(res.statusCode, res.body).toBe(200);
      expect(await lastAction()).toBe('project-membership.demote');

      res = await call(P.ben, 'PATCH', '/api/projects/proj/members/ada', { role: 'Advisor' });
      expect(res.statusCode, res.body).toBe(200);
      expect(await lastAction()).toBe('project-membership.update');
      expect(record('ada')).toMatchObject({ isAdmin: false, role: 'Advisor' });
    });

    it('staff may promote; a plain member may change only their own role', async () => {
      expect((await call(P.sam, 'PATCH', '/api/projects/proj/members/ben', { isAdmin: true }, 'staff')).statusCode).toBe(200);
      await call(P.sam, 'PATCH', '/api/projects/proj/members/ben', { isAdmin: false }, 'staff');

      expect((await call(P.ben, 'PATCH', '/api/projects/proj/members/ben', { role: 'Lead designer' })).statusCode).toBe(200);
      expect(record('ben')!.role).toBe('Lead designer');
      expect((await call(P.ben, 'PATCH', '/api/projects/proj/members/ada', { role: 'x' })).statusCode).toBe(403);
      expect((await call(P.ben, 'PATCH', '/api/projects/proj/members/ben', { isAdmin: true })).statusCode).toBe(403);
    });

    it('only member records can be patched (409 not_a_member); a role over 80 chars is 422', async () => {
      const res = await call(P.ada, 'PATCH', '/api/projects/proj/members/cal', { role: 'x' });
      expect(res.statusCode).toBe(409);
      expect(errCode(res)).toBe('not_a_member');
      expect((await call(P.ada, 'PATCH', '/api/projects/proj/members/ben', { role: 'x'.repeat(81) })).statusCode).toBe(422);
    });
  });

  describe('the last admin', () => {
    it('demote, remove or leave that leaves no active admin is 409 last_admin without confirmLastAdmin', async () => {
      for (const res of [
        await call(P.ada, 'PATCH', '/api/projects/proj/members/ada', { isAdmin: false }),
        await call(P.ada, 'DELETE', '/api/projects/proj/members/ada'),
        await call(P.ada, 'POST', '/api/projects/proj/members/leave', {}),
        await call(P.sam, 'DELETE', '/api/projects/proj/members/ada', undefined, 'staff'),
      ]) {
        expect(res.statusCode, res.body).toBe(409);
        expect(errCode(res)).toBe('last_admin');
      }
      expect(record('ada')).toMatchObject({ state: 'member', isAdmin: true });
    });

    it('succeeds with the confirmation, leaving a project with no admin that staff can fix', async () => {
      const res = await call(P.ada, 'PATCH', '/api/projects/proj/members/ada', { isAdmin: false, confirmLastAdmin: true });
      expect(res.statusCode, res.body).toBe(200);
      expect(env.app.inMemoryState.adminsByProject.get('proj')).toBeUndefined();
      const fix = await call(P.sam, 'PATCH', '/api/projects/proj/members/ben', { isAdmin: true }, 'staff');
      expect(fix.statusCode).toBe(200);
      expect([...(env.app.inMemoryState.adminsByProject.get('proj') ?? [])]).toEqual(['ben']);
    });

    it('a deactivated co-admin does not count as active', async () => {
      await call(P.ada, 'PATCH', '/api/projects/proj/members/ben', { isAdmin: true });
      await call(P.sam, 'POST', '/api/people/ben/deactivate', {}, 'staff');
      const res = await call(P.ada, 'POST', '/api/projects/proj/members/leave', {});
      expect(res.statusCode).toBe(409);
      expect(errCode(res)).toBe('last_admin');
    });

    it('removing the last admin with ?confirmLastAdmin=true succeeds', async () => {
      const res = await call(P.sam, 'DELETE', '/api/projects/proj/members/ada?confirmLastAdmin=true', undefined, 'staff');
      expect(res.statusCode, res.body).toBe(204);
      expect(record('ada')).toBeUndefined();
    });
  });

  describe('leave and remove', () => {
    it('leave moves a member to follower, clearing role, isAdmin, via and joinedAt', async () => {
      const res = await call(P.ben, 'POST', '/api/projects/proj/members/leave', {});
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json<{ data: Rec }>().data).toMatchObject({ state: 'follower' });
      const m = record('ben')!;
      expect(m).toMatchObject({ id: fid(102), state: 'follower', isAdmin: false, followedAt: T });
      expect(m.role ?? null).toBeNull();
      expect(m.via ?? null).toBeNull();
      expect(m.joinedAt ?? null).toBeNull();
      expect(await lastAction()).toBe('project-membership.leave');
      const toml = await env.git('show', 'HEAD:project-memberships/proj/ben.toml');
      expect(toml).not.toMatch(/^(role|via|joinedAt) =/m);
    });

    it('leave with alsoUnfollow deletes the record (204)', async () => {
      const res = await call(P.ben, 'POST', '/api/projects/proj/members/leave', { alsoUnfollow: true });
      expect(res.statusCode).toBe(204);
      expect(record('ben')).toBeUndefined();
    });

    it('leave by a non-member is 409 not_a_member', async () => {
      const res = await call(P.cal, 'POST', '/api/projects/proj/members/leave', {});
      expect(res.statusCode).toBe(409);
      expect(errCode(res)).toBe('not_a_member');
    });

    it('remove deletes the record; followers are not admins’ to remove; a member cannot remove', async () => {
      expect((await call(P.ben, 'DELETE', '/api/projects/proj/members/ada')).statusCode).toBe(403);
      const res = await call(P.ada, 'DELETE', '/api/projects/proj/members/ben');
      expect(res.statusCode).toBe(204);
      expect(record('ben')).toBeUndefined();
      expect(await lastAction()).toBe('project-membership.remove');
      const follower = await call(P.ada, 'DELETE', '/api/projects/proj/members/cal');
      expect(follower.statusCode).toBe(409);
      expect(errCode(follower)).toBe('not_a_member');
    });
  });

  describe('retired endpoints', () => {
    it('POST …/members/join and POST …/change-maintainer answer 410', async () => {
      const join = await call(P.eve, 'POST', '/api/projects/proj/members/join');
      expect(join.statusCode).toBe(410);
      expect(errCode(join)).toBe('join_removed');
      const change = await call(P.ada, 'POST', '/api/projects/proj/change-maintainer', { personSlug: 'ben' });
      expect(change.statusCode).toBe(410);
      expect(errCode(change)).toBe('gone');
      expect(record('eve')).toBeUndefined();
    });
  });

  describe('read shapes', () => {
    it('the project lists members only, admins first, with via only for admins and staff', async () => {
      const anon = (await call(null, 'GET', '/api/projects/proj')).json<{ data: Rec }>().data;
      const memberships = anon['memberships'] as Array<{ person: { slug: string }; isAdmin: boolean; via: string | null }>;
      expect(memberships.map((m) => m.person.slug)).toEqual(['ada', 'ben']);
      expect(memberships[0]!.isAdmin).toBe(true);
      expect(memberships.every((m) => m.via === null)).toBe(true);
      expect(anon['counts']).toMatchObject({ members: 2 });
      expect(anon['viewer']).toBeNull();
      expect(anon['hasActiveAdmin']).toBe(true);

      const asAdmin = (await call(P.ada, 'GET', '/api/projects/proj')).json<{ data: Rec }>().data;
      expect((asAdmin['memberships'] as Array<{ via: string }>)[0]!.via).toBe('legacy');
      expect(asAdmin['viewer']).toMatchObject({ state: 'member', isAdmin: true, muted: false });

      const asFollower = (await call(P.cal, 'GET', '/api/projects/proj')).json<{ data: Rec }>().data;
      expect(asFollower['viewer']).toMatchObject({ state: 'follower', isAdmin: false, muted: true });
    });

    it('no follower or applicant appears in any person or list response', async () => {
      const list = (await call(null, 'GET', '/api/projects?memberSlug=cal')).json<{ data: unknown[] }>();
      expect(list.data).toHaveLength(0);
      const byAdmin = (await call(null, 'GET', '/api/projects?admin=ada')).json<{ data: Array<{ slug: string; admins: Array<{ slug: string }>; memberCount: number }> }>();
      expect(byAdmin.data.map((p) => p.slug)).toEqual(['proj']);
      expect(byAdmin.data[0]!.admins.map((a) => a.slug)).toEqual(['ada']);
      expect(byAdmin.data[0]!.memberCount).toBe(2);
      const alias = (await call(null, 'GET', '/api/projects?maintainer=ada')).json<{ data: unknown[] }>();
      expect(alias.data).toHaveLength(1);
      expect((await call(null, 'GET', '/api/projects?admin=ben')).json<{ data: unknown[] }>().data).toHaveLength(0);

      const cal = (await call(null, 'GET', '/api/people/cal')).json<{ data: { memberships: unknown[] } }>().data;
      expect(cal.memberships).toEqual([]);
      const ada = (await call(null, 'GET', '/api/people/ada')).json<{ data: { memberships: Array<{ isAdmin: boolean }> } }>().data;
      expect(ada.memberships).toEqual([expect.objectContaining({ isAdmin: true, role: 'Founder' })]);

      const people = (await call(null, 'GET', '/api/people?perPage=100')).json<{ data: Array<{ slug: string; memberOfCount: number; adminOfCount: number }> }>().data;
      const bySlug = Object.fromEntries(people.map((p) => [p.slug, p]));
      expect(bySlug['ada']).toMatchObject({ memberOfCount: 1, adminOfCount: 1 });
      expect(bySlug['ben']).toMatchObject({ memberOfCount: 1, adminOfCount: 0 });
      expect(bySlug['cal']).toMatchObject({ memberOfCount: 0, adminOfCount: 0 });
      expect(bySlug['dee']).toMatchObject({ memberOfCount: 0 });
    });

    it('creating a project writes the founder as admin in the same commit', async () => {
      const res = await call(P.eve, 'POST', '/api/projects', { title: 'Fresh Thing', slug: 'fresh-thing' });
      expect(res.statusCode, res.body).toBe(201);
      const s = env.app.inMemoryState;
      const [id] = [...(s.membershipsByProject.get('fresh-thing') ?? [])];
      expect(s.projectMemberships.get(id!)).toMatchObject({
        personSlug: 'eve', state: 'member', isAdmin: true, role: 'Founder', via: 'created',
      });
      const files = await env.git('show', '--name-only', '--format=', 'HEAD');
      expect(files).toContain('projects/fresh-thing.toml');
      expect(files).toContain('project-memberships/fresh-thing/eve.toml');
      expect(await env.git('show', 'HEAD:projects/fresh-thing.toml')).not.toContain('maintainerId');
    });
  });
});
