/**
 * A deactivated member (specs/behaviors/project-membership.md → Spam and
 * deactivated accounts): left out of every public member list and count,
 * shown by name with a Deactivated flag to the project's admins and staff,
 * removable by them, and back as before on reactivation. Their authored
 * content keeps the "Deactivated user" placeholder for everyone.
 *
 * Every person here is invented; addresses are example.org.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { daysAgo, fid, personRecord, startAgentTestEnv, type AgentTestEnv, type Rec } from './helpers/agent-fixtures.js';

const P = { ada: 1, ben: 2, gus: 3, sam: 4, eve: 5 };
const T = '2026-05-01T00:00:00.000Z';
const member = (k: number, person: string, over: Rec = {}): Rec => ({
  id: fid(100 + k), projectSlug: 'proj', personSlug: person, state: 'member', isAdmin: false, muted: false,
  via: 'legacy', followedAt: T, joinedAt: T, createdAt: T, updatedAt: T, ...over,
});

describe('a deactivated member', () => {
  let env: AgentTestEnv;
  beforeEach(async () => {
    env = await startAgentTestEnv({
      records: {
        people: [
          personRecord(P.ada, 'ada'),
          personRecord(P.ben, 'ben'),
          personRecord(P.gus, 'gus', { fullName: 'Gus Gone', deletedAt: daysAgo(1) }),
          personRecord(P.sam, 'sam', { accountLevel: 'staff' }),
          personRecord(P.eve, 'eve'),
        ],
        projects: [{ id: fid(50), slug: 'proj', title: 'Proj', stage: 'testing', featured: false, createdAt: T, updatedAt: T }],
        'project-memberships': [member(1, 'ada', { isAdmin: true }), member(2, 'ben'), member(3, 'gus', { role: 'Designer' })],
        'project-updates': [{ id: fid(200), projectSlug: 'proj', authorId: fid(P.gus), body: 'An old update.', number: 1, createdAt: T, updatedAt: T }],
      },
    });
  });
  afterEach(async () => {
    await env.close();
  });

  const get = async (url: string, who?: number, level: 'user' | 'staff' = 'user') =>
    (await env.app.inject({ method: 'GET', url, ...(who ? { cookies: { cfp_session: await env.cookie(who, level) } } : {}) })).json<{ data: any }>().data; // eslint-disable-line @typescript-eslint/no-explicit-any -- test reads loosely typed JSON

  it('is left out of the public member list, counts and project cards', async () => {
    for (const who of [undefined, P.eve, P.ben]) {
      const p = await get('/api/projects/proj', who);
      expect(p.memberships.map((m: { person: { slug: string } }) => m.person.slug)).toEqual(['ada', 'ben']);
      expect(p.counts.members).toBe(2);
      expect(JSON.stringify(p)).not.toContain('Gus Gone');
      expect(JSON.stringify(p.memberships)).not.toContain('Deactivated user');
    }
    const [card] = await get('/api/projects');
    expect(card.memberCount).toBe(2);
    expect(card.members.map((m: { slug: string }) => m.slug)).toEqual(['ada', 'ben']);
  });

  it('is shown by name with deactivated: true to project admins and staff, who can remove the record', async () => {
    for (const [who, level] of [[P.ada, 'user'], [P.sam, 'staff']] as const) {
      const p = await get('/api/projects/proj', who, level);
      const gus = p.memberships.find((m: { person: { slug: string } }) => m.person.slug === 'gus');
      expect(gus).toMatchObject({ role: 'Designer', person: { slug: 'gus', fullName: 'Gus Gone', deactivated: true } });
      expect(p.counts.members).toBe(2);
    }
    const patch = await env.app.inject({
      method: 'PATCH', url: '/api/projects/proj/members/gus', payload: { role: 'x' },
      cookies: { cfp_session: await env.cookie(P.ada, 'user') },
    });
    expect(patch.statusCode).toBe(404);
    const del = await env.app.inject({
      method: 'DELETE', url: '/api/projects/proj/members/gus', cookies: { cfp_session: await env.cookie(P.ada, 'user') },
    });
    expect(del.statusCode, del.body).toBe(204);
    expect((await get('/api/projects/proj', P.ada)).memberships).toHaveLength(2);
  });

  it('comes back as before on reactivation; their content keeps the placeholder author meanwhile', async () => {
    const update = await get('/api/projects/proj/updates/1');
    expect(update.author).toMatchObject({ slug: null, fullName: 'Deactivated user', deactivated: true });
    await env.app.inject({ method: 'POST', url: '/api/people/gus/reactivate', cookies: { cfp_session: await env.cookie(P.sam, 'staff') } });
    const p = await get('/api/projects/proj');
    expect(p.memberships.map((m: { person: { slug: string } }) => m.person.slug)).toContain('gus');
    expect(p.counts.members).toBe(3);
  });
});
