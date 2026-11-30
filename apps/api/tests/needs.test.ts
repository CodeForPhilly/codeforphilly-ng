/**
 * Needs on applications (plans/needs-on-applications.md): fills by several
 * members that never add anyone, "mark filled" on accept in the same commit,
 * detailsUrl, the role shape's caller state, and express-interest retired.
 *
 * Every person here is invented; addresses are example.org.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  fid,
  minutesAgo,
  personRecord,
  privateProfile,
  startAgentTestEnv,
  type AgentTestEnv,
  type Rec,
} from './helpers/agent-fixtures.js';

const P = { ada: 1, ben: 2, cal: 3, dee: 4, eve: 5, poe: 6 };
const R = { a: fid(300), b: fid(301), c: fid(302), other: fid(303) };
const T = '2026-05-01T00:00:00.000Z';
const RECENT = minutesAgo(60);

const rec = (n: number, person: string, state: string, over: Rec = {}): Rec => ({
  id: fid(100 + n), projectSlug: 'proj', personSlug: person, state, isAdmin: false, muted: false,
  followedAt: T, createdAt: T, updatedAt: T, ...(state === 'member' ? { via: 'legacy', joinedAt: T } : {}), ...over,
});
const role = (id: string, title: string, over: Rec = {}): Rec => ({
  id, projectSlug: 'proj', postedById: fid(P.poe), title, description: `${title} work.`, status: 'open',
  filledByIds: [], createdAt: T, updatedAt: T, ...over,
});

describe('needs', () => {
  let env: AgentTestEnv;
  beforeEach(async () => {
    env = await startAgentTestEnv({
      records: {
        people: Object.entries(P).map(([slug, k]) => personRecord(k, slug)),
        projects: [
          { id: fid(50), slug: 'proj', title: 'Proj', stage: 'testing', featured: false, createdAt: T, updatedAt: T },
          { id: fid(51), slug: 'other', title: 'Other', stage: 'testing', featured: false, createdAt: T, updatedAt: T },
        ],
        'project-memberships': [
          rec(1, 'ada', 'member', { isAdmin: true }),
          rec(2, 'ben', 'member'),
          rec(3, 'cal', 'member'),
          rec(4, 'dee', 'applicant', {
            application: { status: 'open', roleIds: [R.a, R.c], offer: 'Both, please.', submittedAt: RECENT, visibleAt: RECENT, notifiedAt: RECENT },
          }),
          // poe posted the roles while an admin, and no longer is one.
          rec(6, 'poe', 'member'),
        ],
        'help-wanted-roles': [
          role(R.a, 'Frontend dev'),
          role(R.b, 'Mapper'),
          role(R.c, 'Old need', { status: 'closed', closedAt: T }),
          { ...role(R.other, 'Elsewhere'), projectSlug: 'other' },
        ],
      },
      profiles: [privateProfile(fid(P.ada), 'ada@example.org')],
    });
  });
  afterEach(async () => {
    await env.close();
  });

  const call = async (who: number | null, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: Rec) =>
    env.app.inject({
      method,
      url,
      ...(who !== null ? { cookies: { cfp_session: await env.cookie(who, 'user') } } : {}),
      ...(payload !== undefined ? { payload } : {}),
    });
  const roleOf = (id: string) => env.app.inMemoryState.helpWantedRoles.get(id)!;
  const memberCount = () => [...env.app.inMemoryState.projectMemberships.values()].filter((m) => m.projectSlug === 'proj').length;
  const errCode = (res: { json: () => unknown }) => (res.json() as { error: { code: string } }).error.code;

  it('fill with two members records both and sets filled; keepOpen keeps it open; nobody is added', async () => {
    const before = memberCount();
    let res = await call(P.ada, 'POST', `/api/projects/proj/help-wanted/${R.b}/fill`, { filledBySlugs: ['ben', 'cal'], keepOpen: true });
    expect(res.statusCode, res.body).toBe(200);
    expect(roleOf(R.b)).toMatchObject({ status: 'open', filledByIds: [fid(P.ben), fid(P.cal)] });
    expect(res.json<{ data: { filledBy: Array<{ slug: string }> } }>().data.filledBy.map((p) => p.slug)).toEqual(['ben', 'cal']);

    res = await call(P.ada, 'POST', `/api/projects/proj/help-wanted/${R.a}/fill`, { filledBySlugs: ['ben', 'cal'] });
    expect(res.statusCode, res.body).toBe(200);
    expect(roleOf(R.a)).toMatchObject({ status: 'filled', filledByIds: [fid(P.ben), fid(P.cal)] });
    expect(memberCount()).toBe(before);

    expect((await call(P.ada, 'POST', `/api/projects/proj/help-wanted/${R.a}/reopen`)).statusCode).toBe(200);
    expect(roleOf(R.a)).toMatchObject({ status: 'open', filledByIds: [] });
  });

  it('filling with a non-member is 422 not_a_member and adds no one', async () => {
    const before = memberCount();
    for (const slug of ['eve', 'dee']) {
      const res = await call(P.ada, 'POST', `/api/projects/proj/help-wanted/${R.b}/fill`, { filledBySlugs: [slug] });
      expect(res.statusCode).toBe(422);
      expect(errCode(res)).toBe('not_a_member');
    }
    expect(memberCount()).toBe(before);
    expect(roleOf(R.b).status).toBe('open');
  });

  it('accept with fillRoleIds fills those needs in the accept commit', async () => {
    const res = await call(P.ada, 'POST', '/api/projects/proj/applications/dee/accept', { fillRoleIds: [R.a] });
    expect(res.statusCode, res.body).toBe(200);
    expect(roleOf(R.a)).toMatchObject({ status: 'filled', filledByIds: [fid(P.dee)] });
    const files = await env.git('show', '--name-only', '--format=', 'HEAD');
    expect(files).toContain('project-memberships/proj/dee.toml');
    expect(files).toContain(`help-wanted-roles/proj/${R.a}.toml`);
  });

  it('accept refuses a fill the application did not pick, or that is not open (422)', async () => {
    for (const ids of [[R.b], [R.c], [R.other]]) {
      const res = await call(P.ada, 'POST', '/api/projects/proj/applications/dee/accept', { fillRoleIds: ids });
      expect(res.statusCode, JSON.stringify(ids)).toBe(422);
    }
    expect(env.app.inMemoryState.projectMemberships.get(fid(104))!.state).toBe('applicant');
  });

  it('express-interest answers 410; no role carries interestCount; detailsUrl is kept', async () => {
    expect((await call(P.eve, 'POST', `/api/projects/proj/help-wanted/${R.a}/express-interest`, {})).statusCode).toBe(410);
    const posted = await call(P.ada, 'POST', '/api/projects/proj/help-wanted', {
      title: 'Data cleanup', description: 'Tidy the stops.', detailsUrl: 'https://example.org/issues?q=data',
    });
    expect(posted.statusCode, posted.body).toBe(201);
    expect(posted.json<{ data: Rec }>().data['detailsUrl']).toBe('https://example.org/issues?q=data');
    const bad = await call(P.ada, 'POST', '/api/projects/proj/help-wanted', { title: 'X', description: 'Y', detailsUrl: 'http://example.org' });
    expect(bad.statusCode).toBe(422);
    for (const url of ['/api/help-wanted', '/api/projects/proj/help-wanted', '/api/projects/proj']) {
      expect((await call(P.eve, 'GET', url)).body).not.toContain('interestCount');
    }
  });

  it('a poster who is no longer an admin cannot edit their role', async () => {
    expect((await call(P.poe, 'PATCH', `/api/projects/proj/help-wanted/${R.a}`, { title: 'Mine' })).statusCode).toBe(403);
    expect((await call(P.ada, 'PATCH', `/api/projects/proj/help-wanted/${R.a}`, { detailsUrl: 'https://example.org/b' })).statusCode).toBe(200);
  });

  it('each role says enough about the caller to pick the card button', async () => {
    const card = async (who: number | null) =>
      (await call(who, 'GET', '/api/help-wanted')).json<{ data: Array<{ id: string; viewer: Rec | null; permissions: Rec; projectHasActiveAdmin: boolean }> }>()
        .data.find((r) => r.id === R.a)!;
    expect(await card(null)).toMatchObject({ viewer: null, projectHasActiveAdmin: true, permissions: { canApply: false } });
    expect(await card(P.eve)).toMatchObject({ viewer: { state: null, appliedForThis: false }, permissions: { canApply: true } });
    expect(await card(P.dee)).toMatchObject({ viewer: { state: 'applicant', appliedForThis: true }, permissions: { canApply: false } });
    expect(await card(P.ben)).toMatchObject({ viewer: { state: 'member', appliedForThis: false }, permissions: { canApply: false } });
    const elsewhere = (await call(P.eve, 'GET', '/api/help-wanted')).json<{ data: Array<{ id: string; projectHasActiveAdmin: boolean; permissions: Rec }> }>()
      .data.find((r) => r.id === R.other)!;
    expect(elsewhere).toMatchObject({ projectHasActiveAdmin: false, permissions: { canApply: false } });
  });
});
