/**
 * The application event feed for agents (plans/agent-application-feed.md,
 * specs/api/agent-applications.md → GET /api/agent/events): the four event
 * types at the right `at`, the 7-day window, paging that returns every event
 * once across pages and a restart, hidden records left out, admins' Slack
 * ids only when linked, no email anywhere, and the scope.
 *
 * Every person, workspace and Slack id here is invented; addresses are example.org.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from '../src/app.js';
import { FEED_SETTLE_MS } from '../src/services/agent-feed.js';
import {
  JWT_KEY,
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
  ada: 1, bounce: 2, olly: 3, ben: 4, root: 5, sam: 6,
  dee: 10, old: 11, acc: 12, clo: 13, nina: 14, wd: 15, hal: 16, fresh: 17, far: 18, gina: 19,
};
const T = '2026-05-01T00:00:00.000Z';
const ROLE = fid(300);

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
const app = (over: Rec): Rec => ({ application: { status: 'open', roleIds: [], offer: 'Happy to help.', ...over } });

// Times, fixed per run.
const at = {
  deeVisible: minutesAgo(180),
  oldVisible: daysAgo(15),
  oldReminded: daysAgo(1),
  accNotified: minutesAgo(300),
  accDecided: minutesAgo(120),
  cloNotified: minutesAgo(240),
  cloClosed: minutesAgo(60),
  ninaVisible: new Date(Date.now() + 6 * 3600_000).toISOString(),
  wdVisible: minutesAgo(30),
  wdClosed: minutesAgo(90),
  freshNotified: new Date(Date.now() - 10_000).toISOString(),
  ginaVisible: minutesAgo(200),
};

function records(): Record<string, Rec[]> {
  n = 1000;
  return {
    people: [
      ...Object.entries(P).map(([slug, k]) =>
        personRecord(k, slug, {
          ...(slug === 'olly' || slug === 'hal' ? { deletedAt: daysAgo(2) } : {}),
          ...(slug === 'root' ? { accountLevel: 'administrator' } : {}),
          ...(slug === 'sam' ? { accountLevel: 'staff' } : {}),
          ...(slug === 'nina' ? { createdAt: minutesAgo(60) } : {}),
          ...(slug === 'dee' ? { githubUserId: 4242, githubLogin: 'dee-gh' } : {}),
        }),
      ),
    ],
    projects: [
      { id: fid(50), slug: 'proj', title: 'Project Proj', stage: 'testing', featured: false, chatChannel: 'proj-chat', createdAt: T, updatedAt: T },
      { id: fid(51), slug: 'side', title: 'Side', stage: 'testing', featured: false, createdAt: T, updatedAt: T },
    ],
    'help-wanted-roles': [
      { id: ROLE, projectSlug: 'proj', postedById: fid(P.ada), title: 'Frontend dev', description: 'React.', status: 'open', createdAt: T, updatedAt: T },
    ],
    'project-memberships': [
      rec('proj', 'ada', 'member', { isAdmin: true }),
      rec('proj', 'bounce', 'member', { isAdmin: true }),
      rec('proj', 'olly', 'member', { isAdmin: true }),
      rec('proj', 'ben', 'member'),
      rec('side', 'dee', 'member'),
      rec('proj', 'dee', 'applicant', app({ roleIds: [ROLE], submittedAt: at.deeVisible, visibleAt: at.deeVisible, notifiedAt: at.deeVisible })),
      rec('proj', 'old', 'applicant', app({ submittedAt: at.oldVisible, visibleAt: at.oldVisible, notifiedAt: at.oldVisible, remindedAt: at.oldReminded })),
      rec('proj', 'acc', 'member', {
        via: 'application', joinedAt: at.accDecided,
        ...app({ status: 'accepted', submittedAt: at.accNotified, visibleAt: at.accNotified, notifiedAt: at.accNotified, decidedById: fid(P.ada), decidedAt: at.accDecided, decidedVia: 'site' }),
      }),
      rec('proj', 'clo', 'follower', app({
        status: 'closed', submittedAt: at.cloNotified, visibleAt: at.cloNotified, notifiedAt: at.cloNotified,
        closedBy: 'admin', closedAt: at.cloClosed, decidedById: fid(P.ada), decidedAt: at.cloClosed, decidedVia: 'site',
      })),
      // Held: a new account; admins have not been told.
      rec('proj', 'nina', 'applicant', app({ submittedAt: minutesAgo(30), visibleAt: at.ninaVisible, notifiedAt: null })),
      // Withdrawn during the hold, before admins could see it.
      rec('proj', 'wd', 'follower', app({ status: 'closed', submittedAt: minutesAgo(120), visibleAt: at.wdVisible, closedBy: 'applicant', closedAt: at.wdClosed })),
      // Deactivated applicant.
      rec('proj', 'hal', 'applicant', app({ submittedAt: at.deeVisible, visibleAt: at.deeVisible, notifiedAt: at.deeVisible })),
      // Too new to have settled.
      rec('proj', 'fresh', 'applicant', app({ submittedAt: at.freshNotified, visibleAt: at.freshNotified, notifiedAt: at.freshNotified })),
      // Outside the default window entirely.
      rec('proj', 'far', 'applicant', app({ submittedAt: daysAgo(10), visibleAt: daysAgo(10), notifiedAt: daysAgo(10) })),
      // Visible but the sweep has not notified yet.
      rec('proj', 'gina', 'applicant', app({ submittedAt: at.ginaVisible, visibleAt: at.ginaVisible, notifiedAt: null })),
    ],
  };
}

const PROFILES = Object.entries(P).map(([slug, k]) =>
  privateProfile(fid(k), `${slug}@example.org`, {
    ...(slug === 'ada' ? { slack: { teamId: TEAM, userId: 'UADA000001', linkedAt: T } } : {}),
    ...(slug === 'olly' ? { slack: { teamId: TEAM, userId: 'UOLLY00001', linkedAt: T } } : {}),
    // A link in some other workspace never counts.
    ...(slug === 'bounce' ? { slack: { teamId: 'TOTHER0001', userId: 'UBOUNCE001', linkedAt: T } } : {}),
  }),
);

interface Ev {
  cursor: string;
  type: string;
  at: string;
  applicant: { slug: string };
  application: { status: string; decidedBy: { slug: string } | null; decidedVia: string | null; closedBy: string | null; roles: Array<{ title: string }> };
  admins: Array<{ slug: string; slackUserId: string | null }>;
  project: { slug: string; chatChannel: string | null };
}

describe('agent application feed', () => {
  let env: AgentTestEnv;
  let token: string;

  beforeEach(async () => {
    env = await startAgentTestEnv({ records: records(), profiles: PROFILES, env: { SLACK_TEAM_ID: TEAM } });
    token = (await createAgent(env, await env.cookie(P.root, 'administrator'), { slug: 'example-bot', scopes: ['projects:applications:read'] })).token;
  });
  afterEach(async () => {
    await env.close();
  });

  const feed = async (query = '', tok = token) => {
    const res = await env.app.inject({ method: 'GET', url: `/api/agent/events${query}`, ...bearer(tok) });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<{ data: Ev[]; metadata: { next: string } }>();
  };
  const key = (e: Ev) => `${e.type} ${e.applicant.slug}`;

  it('yields each event type once at the right at, in order, from the last 7 days', async () => {
    const { data, metadata } = await feed();
    expect(data.map(key)).toEqual([
      'application.reminder old',
      'application.visible acc',
      'application.visible clo',
      'application.visible dee',
      'application.accepted acc',
      'application.closed clo',
    ]);
    const byKey = new Map(data.map((e) => [key(e), e]));
    expect(byKey.get('application.visible dee')!.at).toBe(at.deeVisible);
    expect(byKey.get('application.reminder old')!.at).toBe(at.oldReminded);
    expect(byKey.get('application.accepted acc')!.at).toBe(at.accDecided);
    expect(byKey.get('application.closed clo')!.at).toBe(at.cloClosed);
    expect(byKey.get('application.accepted acc')!.application).toMatchObject({ status: 'accepted', decidedBy: { slug: 'ada' }, decidedVia: 'site' });
    expect(byKey.get('application.closed clo')!.application).toMatchObject({ status: 'closed', closedBy: 'admin', decidedBy: { slug: 'ada' } });
    expect(byKey.get('application.visible dee')!.application.roles).toEqual([{ id: ROLE, title: 'Frontend dev' }]);
    expect(byKey.get('application.visible dee')!).toMatchObject({
      project: { slug: 'proj', title: 'Project Proj', chatChannel: 'proj-chat' },
      applicant: { slug: 'dee', fullName: 'Test dee', hasGitHubLink: true, memberOf: [{ slug: 'side', title: 'Side' }] },
    });
    expect(metadata.next).toBe(data[data.length - 1]!.cursor);
  });

  it("lists the project's active admins with a Slack id only for a verified link in this workspace, and no email anywhere", async () => {
    const res = await env.app.inject({ method: 'GET', url: '/api/agent/events', ...bearer(token) });
    const { data } = res.json<{ data: Ev[] }>();
    for (const e of data) {
      expect(e.admins).toEqual([
        { slug: 'ada', fullName: 'Test ada', slackUserId: 'UADA000001' },
        { slug: 'bounce', fullName: 'Test bounce', slackUserId: null },
      ]);
    }
    // Schema test on the whole response: no key named like an email, no address.
    const keys: string[] = [];
    const walk = (v: unknown) => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') {
        for (const [k, x] of Object.entries(v)) {
          keys.push(k);
          walk(x);
        }
      }
    };
    walk(res.json());
    expect(keys.filter((k) => /mail/i.test(k))).toEqual([]);
    expect(res.body).not.toMatch(/@/);
    expect(res.body).not.toContain('UOLLY00001');
    expect(res.body).not.toContain('UBOUNCE001');
  });

  it('pages with next: every event exactly once across pages and across a restart', async () => {
    const all = (await feed()).data.map((e) => e.cursor);
    const first = await feed('?limit=2');
    expect(first.data).toHaveLength(2);

    // A restart: a second app on the same stores reads on from the cursor.
    const second = await buildApp({
      serverOptions: { logger: false },
      overrideEnv: {
        CFP_DATA_REPO_PATH: env.dataPath,
        STORAGE_BACKEND: 'filesystem',
        CFP_PRIVATE_STORAGE_PATH: env.privatePath,
        CFP_JWT_SIGNING_KEY: JWT_KEY,
        NODE_ENV: 'test',
        SLACK_TEAM_ID: TEAM,
      },
    });
    await second.ready();
    try {
      const seen = first.data.map((e) => e.cursor);
      let next = first.metadata.next;
      for (let i = 0; i < 10; i++) {
        const res = await second.inject({ method: 'GET', url: `/api/agent/events?limit=2&after=${next}`, ...bearer(token) });
        expect(res.statusCode, res.body).toBe(200);
        const page = res.json<{ data: Ev[]; metadata: { next: string } }>();
        if (page.data.length === 0) {
          expect(page.metadata.next).toBe(next);
          break;
        }
        seen.push(...page.data.map((e) => e.cursor));
        next = page.metadata.next;
      }
      expect(seen).toEqual(all);
    } finally {
      await second.close();
    }
  });

  it('a held application yields nothing until admins are notified; a deactivated applicant’s events vanish', async () => {
    const svc = env.app.services.agentFeed;
    expect((await feed()).data.some((e) => ['nina', 'wd', 'hal', 'gina', 'far'].includes(e.applicant.slug))).toBe(false);

    // The hold ends and the sweep notifies admins; once settled, the event appears at notifiedAt.
    const later = new Date(Date.parse(at.ninaVisible) + 60_000);
    await env.app.applicationSweep.sweep(later);
    const afterSweep = await svc.events({}, new Date(Math.max(later.getTime(), Date.now()) + FEED_SETTLE_MS + 1000));
    const nina = afterSweep.data.find((e) => e.applicant.slug === 'nina');
    expect(nina?.type).toBe('application.visible');
    expect(afterSweep.data.find((e) => e.applicant.slug === 'gina')?.type).toBe('application.visible');
    expect(afterSweep.data.some((e) => e.applicant.slug === 'wd')).toBe(false);

    // dee is deactivated: every one of their events drops out.
    const s = env.app.inMemoryState;
    s.people.set(fid(P.dee), { ...s.people.get(fid(P.dee))!, deletedAt: new Date().toISOString() });
    expect((await feed()).data.some((e) => e.applicant.slug === 'dee')).toBe(false);
  });

  it('holds back events younger than a minute, and an empty page still gives a cursor to read on from', async () => {
    const svc = env.app.services.agentFeed;
    const now = await svc.events({});
    expect(now.data.some((e) => e.applicant.slug === 'fresh')).toBe(false);
    const soon = await svc.events({ after: now.next }, new Date(Date.now() + FEED_SETTLE_MS + 1000));
    expect(soon.data.map((e) => e.applicant.slug)).toEqual(['fresh']);

    const empty = await svc.events({ after: soon.next }, new Date(Date.now() + FEED_SETTLE_MS + 2000));
    expect(empty.data).toEqual([]);
    expect(empty.next).toBe(soon.next);
  });

  it('refuses a grant without the scope, staff and anonymous callers (401), and a bad cursor (422)', async () => {
    const linkOnly = (await createAgent(env, await env.cookie(P.root, 'administrator'), { slug: 'link-bot', scopes: ['slack:link'] })).token;
    expect((await env.app.inject({ method: 'GET', url: '/api/agent/events', ...bearer(linkOnly) })).statusCode).toBe(401);
    expect((await env.app.inject({ method: 'GET', url: '/api/agent/events', cookies: { cfp_session: await env.cookie(P.sam, 'staff') } })).statusCode).toBe(401);
    expect((await env.app.inject({ method: 'GET', url: '/api/agent/events' })).statusCode).toBe(401);
    const bad = await env.app.inject({ method: 'GET', url: '/api/agent/events?after=nonsense', ...bearer(token) });
    expect(bad.statusCode).toBe(422);
  });
});
