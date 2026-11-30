/**
 * An agent records a project admin's accept or close from Slack
 * (plans/agent-decide-on-behalf.md, specs/api/agent-applications.md →
 * POST …/decision, specs/behaviors/authorization.md → On behalf of a
 * project admin). The happy paths, the commit and record, the confirmation
 * email, and every refusal: unlinked, other workspace, linked to a
 * non-admin, staff who is not an admin, deactivated, demoted, wrong
 * project, missing scope or companions, the daily cap, replay, and every
 * other route the grant must not reach.
 *
 * Every person, workspace and Slack id here is invented; addresses are example.org.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProjectMembership } from '@cfp/shared/schemas';

import { AGENT_DECISIONS_PER_DAY } from '../src/services/agent-decision.js';
import { StateApply } from '../src/store/state-apply.js';
import {
  bearer,
  createAgent,
  daysAgo,
  fid,
  minutesAgo,
  mintGrant,
  personRecord,
  privateProfile,
  startAgentTestEnv,
  type AgentTestEnv,
  type Rec,
} from './helpers/agent-fixtures.js';

const TEAM = 'TEXAMPLE01';
const P = {
  ada: 1, olly: 2, dana: 3, sam: 4, ben: 5, ivy: 6, root: 7, una: 8,
  cara: 10, dev: 11, eli: 12, fay: 13, gus: 14, hana: 15,
};
const U = { ada: 'UADA000001', olly: 'UOLLY00001', dana: 'UDANA00001', sam: 'USAM000001', ivy: 'UIVY000001', ben: 'UBEN000001' };
const ROLE = fid(300);
const T = '2026-05-01T00:00:00.000Z';
const RECENT = minutesAgo(90);
const NOTE = 'We are full on frontend this season, thank you.';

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
const project = (k: number, slug: string): Rec => ({
  id: fid(50 + k), slug, title: `Project ${slug}`, stage: 'testing', featured: false, chatChannel: slug, createdAt: T, updatedAt: T,
});

function records(): Record<string, Rec[]> {
  n = 1000;
  return {
    people: Object.entries(P).map(([slug, k]) =>
      personRecord(k, slug, {
        ...(slug === 'olly' ? { deletedAt: daysAgo(1) } : {}),
        ...(slug === 'sam' ? { accountLevel: 'staff' } : {}),
        ...(slug === 'root' ? { accountLevel: 'administrator' } : {}),
        ...(slug === 'una' ? { accountLevel: 'staff' } : {}),
      }),
    ),
    projects: [project(0, 'proj'), project(1, 'side')],
    'help-wanted-roles': [
      { id: ROLE, projectSlug: 'proj', postedById: fid(P.ada), title: 'Frontend dev', description: 'React.', status: 'open', createdAt: T, updatedAt: T },
    ],
    'project-memberships': [
      rec('proj', 'ada', 'member', { isAdmin: true, role: 'Founder' }),
      rec('proj', 'olly', 'member', { isAdmin: true }), // deactivated admin
      rec('proj', 'dana', 'member'), // a member, not (or no longer) an admin
      rec('proj', 'ben', 'member'),
      rec('proj', 'una', 'member', { isAdmin: true }), // staff who is an admin here: counts as an admin
      rec('side', 'ivy', 'member', { isAdmin: true }), // admin of another project only
      rec('proj', 'cara', 'applicant', openApp({ roleIds: [ROLE] })),
      rec('proj', 'dev', 'applicant', openApp()),
      rec('proj', 'eli', 'applicant', openApp()),
      rec('proj', 'fay', 'applicant', openApp({ visibleAt: new Date(Date.now() + 6 * 3600_000).toISOString(), notifiedAt: null })),
      rec('proj', 'gus', 'member', {
        via: 'application', joinedAt: minutesAgo(30),
        ...openApp({ status: 'accepted', decidedById: fid(P.ada), decidedAt: minutesAgo(30), decidedVia: 'site' }),
      }),
      rec('proj', 'hana', 'applicant', openApp()),
    ],
  };
}

const slack = (userId: string, teamId = TEAM): Rec => ({ slack: { teamId, userId, linkedAt: T } });
const PROFILES = Object.entries(P).map(([slug, k]) =>
  privateProfile(fid(k), `${slug}@example.org`, {
    ...(slug === 'ada' ? slack(U.ada) : {}),
    ...(slug === 'olly' ? slack(U.olly) : {}),
    ...(slug === 'dana' ? slack(U.dana) : {}),
    ...(slug === 'sam' ? slack(U.sam) : {}),
    ...(slug === 'ivy' ? slack(U.ivy) : {}),
    ...(slug === 'una' ? slack('UUNA000001') : {}),
    // ben's link is in some other workspace.
    ...(slug === 'ben' ? slack(U.ben, 'TOTHER0001') : {}),
  }),
);

const ALL = ['slack:link', 'projects:applications:read', 'projects:applications:decide'];

describe('agent decisions on a project admin’s behalf', () => {
  let env: AgentTestEnv;
  let agent: { token: string; grantId: string; personId: string };
  let adminCookie: string;

  beforeEach(async () => {
    env = await startAgentTestEnv({ records: records(), profiles: PROFILES, env: { SLACK_TEAM_ID: TEAM } });
    adminCookie = await env.cookie(P.root, 'administrator');
    agent = await createAgent(env, adminCookie, { slug: 'example-bot', scopes: ALL });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await env.close();
  });

  const decide = (person: string, body: Rec, token = agent.token, projectSlug = 'proj') =>
    env.app.inject({
      method: 'POST',
      url: `/api/agent/applications/${projectSlug}/${person}/decision`,
      ...bearer(token),
      payload: body,
    });
  const by = (userId: string, teamId = TEAM) => ({ slackTeamId: teamId, slackUserId: userId });
  const record = (person: string, projectSlug = 'proj'): ProjectMembership | undefined => {
    const s = env.app.inMemoryState;
    for (const id of s.membershipsByPerson.get(person) ?? []) {
      const m = s.projectMemberships.get(id);
      if (m?.projectSlug === projectSlug) return m;
    }
    return undefined;
  };
  const head = async () => (await env.git('rev-parse', 'HEAD')).trim();
  const lastCommit = async () => env.git('log', '-1', '--format=%an <%ae>%n%B');
  const spies = () => ({
    applicant: vi.spyOn(env.app.notifier, 'notifyApplicationDecision'),
    confirm: vi.spyOn(env.app.notifier, 'notifyAgentDecisionConfirmation'),
  });
  const settle = () => new Promise((r) => setTimeout(r, 20));
  const errCode = (res: { json: () => unknown }) => (res.json() as { error: { code: string } }).error.code;

  it('accepts for a linked active admin: the record names the admin and the grant, the commit is the agent’s', async () => {
    const mail = spies();
    const res = await decide('cara', { decision: 'accept', onBehalfOf: by(U.ada), fillRoleIds: [ROLE] });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<{ data: unknown }>().data).toEqual({ state: 'member', decidedBy: { slug: 'ada' } });

    const m = record('cara')!;
    expect(m).toMatchObject({ state: 'member', via: 'application', role: 'Frontend dev' });
    expect(m.application).toMatchObject({
      status: 'accepted', decidedById: fid(P.ada), decidedVia: 'agent', agentGrantId: agent.grantId,
    });
    expect(env.app.inMemoryState.helpWantedRoles.get(ROLE)).toMatchObject({ status: 'filled' });

    const commit = await lastCommit();
    expect(commit).toMatch(/^Example example-bot <example-bot@users\.noreply\.codeforphilly\.org>/);
    expect(commit).toMatch(/^Action: project-membership\.accept$/m);
    expect(commit).toMatch(/^Actor-Kind: agent$/m);
    expect(commit).toMatch(new RegExp(`^Grant-Id: ${agent.grantId}$`, 'm'));
    expect(commit).toMatch(/^On-Behalf-Of: ada$/m);
    expect(commit).not.toContain(U.ada);

    await settle();
    expect(mail.applicant).toHaveBeenCalledTimes(1);
    expect(mail.applicant.mock.calls[0]![0]).toMatchObject({ email: 'cara@example.org', outcome: 'accepted' });
    expect(mail.confirm).toHaveBeenCalledTimes(1);
    expect(mail.confirm.mock.calls[0]![0]).toMatchObject({
      email: 'ada@example.org', decision: 'accepted', applicantName: 'Test cara', projectSlug: 'proj', agentName: 'Example example-bot',
    });
  });

  it('closes for a linked active admin; the note goes to the applicant only, never to the record or a commit', async () => {
    const mail = spies();
    const res = await decide('dev', { decision: 'close', onBehalfOf: by(U.ada), note: NOTE });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<{ data: unknown }>().data).toEqual({ state: 'follower', decidedBy: { slug: 'ada' } });
    expect(record('dev')!.application).toMatchObject({
      status: 'closed', closedBy: 'admin', decidedById: fid(P.ada), decidedVia: 'agent', agentGrantId: agent.grantId,
    });
    const commit = await lastCommit();
    expect(commit).toMatch(/^Action: project-membership\.close$/m);
    expect(commit).toMatch(/^Closed-By: admin$/m);
    expect(commit).toMatch(/^On-Behalf-Of: ada$/m);
    expect(await env.git('log', '--all', '-p')).not.toContain(NOTE);
    await settle();
    expect(mail.applicant.mock.calls[0]![0]).toMatchObject({ email: 'dev@example.org', outcome: 'closed', note: NOTE });
    expect(mail.confirm).toHaveBeenCalledTimes(1);
    expect(mail.confirm.mock.calls[0]![0]).toMatchObject({ email: 'ada@example.org', decision: 'closed' });
  });

  it('a staff member who is also an admin of the project counts as an admin', async () => {
    const res = await decide('eli', { decision: 'accept', onBehalfOf: by('UUNA000001') });
    expect(res.statusCode, res.body).toBe(200);
    expect(record('eli')!.application!.decidedById).toBe(fid(P.una));
  });

  describe('refuses with 403 not_project_admin, writing and sending nothing', () => {
    const cases: Array<[string, () => Rec]> = [
      ['an unlinked Slack user', () => by('UNOBODY001')],
      ['a Slack id linked in another workspace', () => by(U.ben, 'TOTHER0001')],
      ['an admin’s Slack id named in another workspace', () => by(U.ada, 'TOTHER0001')],
      ['a Slack user linked to an account that is not an admin', () => by(U.dana)],
      ['linked staff who is not an admin of the project', () => by(U.sam)],
      ['a deactivated admin', () => by(U.olly)],
      ['an admin of a different project', () => by(U.ivy)],
    ];
    for (const [label, who] of cases) {
      it(label, async () => {
        const mail = spies();
        const before = await head();
        for (const decision of ['accept', 'close']) {
          const res = await decide('cara', { decision, onBehalfOf: who() });
          expect(res.statusCode, res.body).toBe(403);
          expect(errCode(res)).toBe('not_project_admin');
        }
        expect(await head()).toBe(before);
        expect(record('cara')!.state).toBe('applicant');
        await settle();
        expect(mail.applicant).not.toHaveBeenCalled();
        expect(mail.confirm).not.toHaveBeenCalled();
      });
    }

    it('an admin demoted since: refused at once', async () => {
      expect((await decide('cara', { decision: 'close', onBehalfOf: by(U.ada) })).statusCode).toBe(200);
      const demote = await env.app.inject({
        method: 'PATCH',
        url: '/api/projects/proj/members/ada',
        cookies: { cfp_session: adminCookie },
        payload: { isAdmin: false, confirmLastAdmin: true },
      });
      expect(demote.statusCode, demote.body).toBe(200);
      const res = await decide('dev', { decision: 'accept', onBehalfOf: by(U.ada) });
      expect(res.statusCode).toBe(403);
      expect(record('dev')!.state).toBe('applicant');
    });

    it('an admin who disconnected Slack: refused', async () => {
      const del = await env.app.inject({ method: 'DELETE', url: '/api/account/slack-link', cookies: { cfp_session: await env.cookie(P.ada, 'user') } });
      expect(del.statusCode).toBe(204);
      expect((await decide('cara', { decision: 'accept', onBehalfOf: by(U.ada) })).statusCode).toBe(403);
    });

    it('no workspace configured: refused for everyone', async () => {
      await env.close();
      env = await startAgentTestEnv({ records: records(), profiles: PROFILES });
      agent = await createAgent(env, await env.cookie(P.root, 'administrator'), { slug: 'example-bot', scopes: ALL });
      expect((await decide('cara', { decision: 'accept', onBehalfOf: by(U.ada) })).statusCode).toBe(403);
    });
  });

  describe('scope', () => {
    it('a grant without the decide scope, staff and anonymous callers get 401', async () => {
      const readLink = await mintGrant(env, adminCookie, 'example-bot', ['slack:link', 'projects:applications:read']);
      expect((await decide('cara', { decision: 'accept', onBehalfOf: by(U.ada) }, readLink.token)).statusCode).toBe(401);
      const asStaff = await env.app.inject({
        method: 'POST', url: '/api/agent/applications/proj/cara/decision',
        cookies: { cfp_session: await env.cookie(P.sam, 'staff') },
        payload: { decision: 'accept', onBehalfOf: by(U.ada) },
      });
      expect(asStaff.statusCode).toBe(401);
      const asAdminOfProject = await env.app.inject({
        method: 'POST', url: '/api/agent/applications/proj/cara/decision',
        cookies: { cfp_session: await env.cookie(P.ada, 'user') },
        payload: { decision: 'accept', onBehalfOf: by(U.ada) },
      });
      expect(asAdminOfProject.statusCode).toBe(401);
      const anon = await env.app.inject({ method: 'POST', url: '/api/agent/applications/proj/cara/decision', payload: { decision: 'accept', onBehalfOf: by(U.ada) } });
      expect(anon.statusCode).toBe(401);
      expect(record('cara')!.state).toBe('applicant');
    });

    it('a grant holding decide without its companions is refused at use (401)', async () => {
      for (const scopes of [
        ['projects:applications:decide'],
        ['projects:applications:decide', 'slack:link'],
        ['projects:applications:decide', 'projects:applications:read'],
      ]) {
        // As if a grant record had been written by hand: mint rejects these.
        const g = env.app.inMemoryState.agentGrants.get(agent.grantId)!;
        env.app.inMemoryState.agentGrants.set(agent.grantId, { ...g, scopes: scopes as typeof g.scopes });
        const res = await decide('cara', { decision: 'accept', onBehalfOf: by(U.ada) });
        expect(res.statusCode, scopes.join(',')).toBe(401);
      }
      expect(record('cara')!.state).toBe('applicant');
    });

    it('a revoked grant is refused', async () => {
      const revoke = await env.app.inject({
        method: 'POST', url: `/api/admin/agents/example-bot/grants/${agent.grantId}/revoke`, cookies: { cfp_session: adminCookie }, payload: {},
      });
      expect(revoke.statusCode, revoke.body).toBe(200);
      expect((await decide('cara', { decision: 'accept', onBehalfOf: by(U.ada) })).statusCode).toBe(401);
    });
  });

  describe('what it reaches', () => {
    it('only open, visible applications: a held one, a decided one and a replay are 404', async () => {
      expect((await decide('fay', { decision: 'accept', onBehalfOf: by(U.ada) })).statusCode).toBe(404);
      expect((await decide('gus', { decision: 'close', onBehalfOf: by(U.ada) })).statusCode).toBe(404);
      expect((await decide('cara', { decision: 'accept', onBehalfOf: by(U.ada) })).statusCode).toBe(200);
      const before = await head();
      expect((await decide('cara', { decision: 'accept', onBehalfOf: by(U.ada) })).statusCode).toBe(404);
      expect((await decide('cara', { decision: 'close', onBehalfOf: by(U.ada) })).statusCode).toBe(404);
      expect(await head()).toBe(before);
      expect((await decide('nobody', { decision: 'accept', onBehalfOf: by(U.ada) })).statusCode).toBe(404);
    });

    it('never adds, removes or promotes members, or touches needs or the project, through any route', async () => {
      const before = await head();
      const tries: Array<[string, string, Rec | undefined]> = [
        ['POST', '/api/projects/proj/members', { personSlug: 'hana', isAdmin: true }],
        ['PATCH', '/api/projects/proj/members/ben', { isAdmin: true }],
        ['DELETE', '/api/projects/proj/members/ben', undefined],
        ['POST', '/api/projects/proj/applications/hana/accept', {}],
        ['POST', '/api/projects/proj/applications/hana/close', {}],
        ['POST', '/api/projects/proj/help-wanted', { title: 'Spam', description: 'x' }],
        ['PATCH', `/api/projects/proj/help-wanted/${ROLE}`, { title: 'Changed' }],
        ['POST', `/api/projects/proj/help-wanted/${ROLE}/close`, {}],
        ['PATCH', '/api/projects/proj', { title: 'Changed' }],
        ['DELETE', '/api/projects/proj', undefined],
        ['POST', '/api/projects/proj/follow', {}],
        ['POST', '/api/projects/proj/applications', { offer: 'hi' }],
      ];
      for (const [method, url, payload] of tries) {
        const res = await env.app.inject({ method: method as 'POST', url, ...bearer(agent.token), ...(payload ? { payload } : {}) });
        expect([401, 403, 404], `${method} ${url} → ${res.statusCode}`).toContain(res.statusCode);
      }
      // The decision endpoint itself takes no isAdmin or anything else.
      const promote = await decide('hana', { decision: 'accept', onBehalfOf: by(U.ada), isAdmin: true });
      expect(promote.statusCode).toBe(422);
      expect(await head()).toBe(before);
      expect(record('hana')!.state).toBe('applicant');
    });

    it('git log --grep On-Behalf-Of lists exactly the agent’s decisions', async () => {
      // A site decision by the admin herself carries no On-Behalf-Of.
      const site = await env.app.inject({
        method: 'POST', url: '/api/projects/proj/applications/hana/accept', cookies: { cfp_session: await env.cookie(P.ada, 'user') }, payload: {},
      });
      expect(site.statusCode, site.body).toBe(200);
      expect((await decide('cara', { decision: 'accept', onBehalfOf: by(U.ada) })).statusCode).toBe(200);
      expect((await decide('dev', { decision: 'close', onBehalfOf: by('UUNA000001') })).statusCode).toBe(200);
      const listed = (await env.git('log', '--grep=^On-Behalf-Of: ', '--format=%ae %(trailers:key=On-Behalf-Of,valueonly,separator=)'))
        .trim()
        .split('\n');
      expect(listed).toEqual([
        'example-bot@users.noreply.codeforphilly.org una',
        'example-bot@users.noreply.codeforphilly.org ada',
      ]);
    });
  });

  describe('the daily cap', () => {
    /** Commit `count` agent decisions to the data repo, `ageMs` ago, for `grantId`. */
    const seedDecisions = async (count: number, grantId: string, ageMs: number) => {
      const at = new Date(Date.now() - ageMs).toISOString();
      const ms: ProjectMembership[] = [];
      for (let i = 0; i < count; i++) {
        ms.push({
          id: fid(5000 + ageMs / 1000 + i), projectSlug: 'side', personSlug: `seed-${ageMs / 1000}-${i}`, state: 'member', isAdmin: false, muted: false,
          via: 'application', followedAt: T, joinedAt: at, createdAt: T, updatedAt: at,
          application: { status: 'accepted', roleIds: [], offer: 'x', submittedAt: T, visibleAt: T, decidedById: fid(P.ivy), decidedAt: at, decidedVia: 'agent', agentGrantId: grantId },
        } as ProjectMembership);
      }
      await env.app.store.transact({ message: 'seed agent decisions', author: { name: 'cfp test', email: 'test@example.org' } }, async (tx) => {
        for (const m of ms) await tx.public['project-memberships'].upsert(m);
      });
      const apply = new StateApply();
      for (const m of ms) apply.upsertMembership(m);
      apply.apply(env.app.inMemoryState, env.app.fts);
    };

    it(`the ${AGENT_DECISIONS_PER_DAY + 1}st decision in 24 hours is 429, counted across the agent’s grants`, async () => {
      const second = await mintGrant(env, adminCookie, 'example-bot', ALL);
      await seedDecisions(AGENT_DECISIONS_PER_DAY - 2, agent.grantId, 3600_000);
      await seedDecisions(5, agent.grantId, 25 * 3600_000); // older than a day: not counted
      expect((await decide('cara', { decision: 'accept', onBehalfOf: by(U.ada) })).statusCode).toBe(200); // 29
      expect((await decide('dev', { decision: 'accept', onBehalfOf: by(U.ada) }, second.token)).statusCode).toBe(200); // 30
      const before = await head();
      const over = await decide('eli', { decision: 'close', onBehalfOf: by(U.ada) });
      expect(over.statusCode).toBe(429);
      expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
      const viaSecond = await decide('eli', { decision: 'close', onBehalfOf: by(U.ada) }, second.token);
      expect(viaSecond.statusCode).toBe(429);
      expect(await head()).toBe(before);
      expect(record('eli')!.state).toBe('applicant');
    });

    it('a decision whose record is later replaced still counts (the in-process log)', async () => {
      await seedDecisions(AGENT_DECISIONS_PER_DAY - 1, agent.grantId, 3600_000);
      expect((await decide('cara', { decision: 'accept', onBehalfOf: by(U.ada) })).statusCode).toBe(200);
      // The member is removed: the record (and its application) is gone.
      const remove = await env.app.inject({ method: 'DELETE', url: '/api/projects/proj/members/cara', cookies: { cfp_session: adminCookie } });
      expect(remove.statusCode, remove.body).toBe(204);
      expect((await decide('dev', { decision: 'accept', onBehalfOf: by(U.ada) })).statusCode).toBe(429);
    });
  });
});
