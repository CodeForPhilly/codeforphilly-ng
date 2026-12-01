/**
 * The account-claim queue for staff and for agents (plans/claim-queue-clarity.md,
 * specs/api/account-claim.md → staff queue and GET /api/agent/account-claims):
 * the staff queue's member facts, the agent feed's scope, its allow-listed
 * fields with no evidence and no address, and where a staff note ends up.
 *
 * Every person, login and address here is invented; addresses are example.org.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { issueClaimPending } from '../src/auth/jwt.js';
import {
  JWT_KEY,
  bearer,
  createAgent,
  daysAgo,
  fid,
  personRecord,
  privateProfile,
  startAgentTestEnv,
  type AgentTestEnv,
  type Rec,
} from './helpers/agent-fixtures.js';

const P = { root: 1, sam: 2, oldie: 3, merger: 4, fresh: 5, linked: 6, gone: 7 };
const T = '2026-05-01T00:00:00.000Z';
const R = { old: fid(901), nobody: fid(902), address: fid(903), merge: fid(904), linked: fid(905), gone: fid(906), denied: fid(907) };
const SECRET = 'evidence-marker-do-not-leak';

function claim(id: string, over: Rec): Rec {
  return {
    id,
    type: 'pre-onboarding',
    claimedPersonId: null,
    claimedSlug: 'x',
    requesterGithubLogin: 'someone-gh',
    requesterGithubId: 70000 + Number(id.slice(-3)),
    requesterPersonId: null,
    evidence: `${SECRET}: I worked on the example project; write to me at private-${id.slice(-3)}@example.org`,
    status: 'open',
    submittedAt: T,
    reviewedAt: null,
    reviewedBy: null,
    reviewedReason: null,
    ...over,
  };
}

const CLAIMS: Rec[] = [
  claim(R.merge, { type: 'post-onboarding-merge', claimedSlug: 'merger', claimedPersonId: fid(P.merger), requesterGithubLogin: 'fresh-gh', requesterGithubId: 5005, requesterPersonId: fid(P.fresh), submittedAt: daysAgo(3) }),
  claim(R.old, { claimedSlug: 'oldie', claimedPersonId: fid(P.oldie), requesterGithubLogin: 'oldie-gh', submittedAt: daysAgo(10) }),
  claim(R.nobody, { claimedSlug: 'Nobody-Here', submittedAt: daysAgo(9) }),
  claim(R.address, { claimedSlug: 'old.address@example.org', submittedAt: daysAgo(8) }),
  claim(R.linked, { claimedSlug: 'linked', claimedPersonId: fid(P.linked), submittedAt: daysAgo(7) }),
  claim(R.gone, { claimedSlug: 'gone', claimedPersonId: fid(P.gone), submittedAt: daysAgo(6) }),
  claim(R.denied, { claimedSlug: 'oldie', claimedPersonId: fid(P.oldie), status: 'denied', reviewedAt: daysAgo(1), reviewedBy: fid(P.sam), reviewedReason: 'no' }),
];

function records(): Record<string, Rec[]> {
  return {
    people: [
      personRecord(P.root, 'root', { accountLevel: 'administrator' }),
      personRecord(P.sam, 'sam', { accountLevel: 'staff' }),
      personRecord(P.oldie, 'oldie', { legacyId: 4242, createdAt: '2017-03-02T00:00:00.000Z' }),
      personRecord(P.merger, 'merger', { legacyId: 4343 }),
      personRecord(P.fresh, 'fresh', { createdAt: daysAgo(20), githubUserId: 5005, githubLogin: 'fresh-gh' }),
      personRecord(P.linked, 'linked', { githubUserId: 6006, githubLogin: 'linked-gh' }),
      personRecord(P.gone, 'gone', { deletedAt: daysAgo(2) }),
    ],
    projects: [{ id: fid(50), slug: 'proj', title: 'Project Proj', stage: 'testing', featured: false, createdAt: T, updatedAt: T }],
    'project-memberships': [
      { id: fid(60), projectSlug: 'proj', personSlug: 'oldie', state: 'member', isAdmin: false, muted: false, via: 'legacy', joinedAt: T, followedAt: T, createdAt: T, updatedAt: T },
    ],
  };
}

const PROFILES = Object.entries(P).map(([slug, k]) => privateProfile(fid(k), `${slug}-profile@example.org`));

interface StaffItem {
  requestId: string;
  type: string;
  claimedSlug: string;
  claimedPerson: null | { slug: string; fullName: string; createdAt: string; imported: boolean; githubLogin: string | null; memberOfCount: number; isAgent: boolean };
  requesterGithubLogin: string;
  requesterPerson: null | { slug: string; fullName: string; createdAt: string };
  evidence: string;
}

interface AgentItem {
  requestId: string;
  type: string;
  submittedAt: string;
  claimedText: string | null;
  resolves: boolean;
  claimedPersonSlug: string | null;
  requesterGithubLogin: string;
}

describe('account-claim queue: staff view and agent feed', () => {
  let env: AgentTestEnv;
  let token: string;
  let staff: string;

  beforeAll(async () => {
    env = await startAgentTestEnv({
      records: records(),
      profiles: PROFILES,
      privateFiles: { 'account-claim-requests.jsonl': CLAIMS },
    });
    // Minting a grant with the new scope works (agent-grants v3).
    token = (await createAgent(env, await env.cookie(P.root, 'administrator'), { slug: 'example-bot', scopes: ['account-claims:read'] })).token;
    staff = await env.cookie(P.sam, 'staff');
  }, 60_000);
  afterAll(async () => {
    await env.close();
  });

  const staffQueue = async () => {
    const res = await env.app.inject({ method: 'GET', url: '/api/staff/account-claim/queue', cookies: { cfp_session: staff } });
    expect(res.statusCode, res.body).toBe(200);
    return res.json<{ data: StaffItem[] }>().data;
  };

  it("gives staff the claimed member's facts, null when the claim names no live member", async () => {
    const data = await staffQueue();
    expect(data.map((d) => d.requestId)).toEqual([R.old, R.nobody, R.address, R.linked, R.gone, R.merge]);
    const by = new Map(data.map((d) => [d.requestId, d]));
    expect(by.get(R.old)!.claimedPerson).toEqual({
      slug: 'oldie',
      fullName: 'Test oldie',
      createdAt: '2017-03-02T00:00:00.000Z',
      imported: true,
      githubLogin: null,
      memberOfCount: 1,
      isAgent: false,
    });
    expect(by.get(R.old)!.requesterPerson).toBeNull();
    expect(by.get(R.nobody)!.claimedPerson).toBeNull();
    expect(by.get(R.address)!.claimedPerson).toBeNull();
    expect(by.get(R.gone)!.claimedPerson).toBeNull();
    expect(by.get(R.linked)!.claimedPerson).toMatchObject({ slug: 'linked', imported: false, githubLogin: 'linked-gh' });
    expect(by.get(R.merge)!.claimedPerson).toMatchObject({ slug: 'merger', imported: true });
    expect(by.get(R.merge)!.requesterPerson).toEqual({ slug: 'fresh', fullName: 'Test fresh', createdAt: expect.any(String) });
    // Staff still see the evidence; that is what they review.
    expect(by.get(R.old)!.evidence).toContain(SECRET);
  });

  it('marks a claim naming an agent account as one in the staff view', async () => {
    const claimToken = await issueClaimPending({ ghId: '8008', ghLogin: 'example-bot', ghName: 'Someone', ghEmails: [] }, [], JWT_KEY);
    const sent = await env.app.inject({
      method: 'POST',
      url: '/api/account-claim/request-staff-review',
      remoteAddress: '10.9.0.1',
      cookies: { cfp_claim: claimToken },
      payload: { claimedSlug: 'example-bot', evidence: 'That bot is me.' },
    });
    expect(sent.statusCode, sent.body).toBe(202);
    const item = (await staffQueue()).find((i) => i.claimedSlug === 'example-bot');
    expect(item?.claimedPerson).toMatchObject({ slug: 'example-bot', isAgent: true });
    // Leave the queue as the other tests expect it.
    const deny = await env.app.inject({ method: 'POST', url: `/api/staff/account-claim/${item!.requestId}/deny`, cookies: { cfp_session: staff }, payload: {} });
    expect(deny.statusCode, deny.body).toBe(200);
  });

  it('refuses the agent feed without the scope: another scope, staff, a member, anonymous (401)', async () => {
    const other = (await createAgent(env, await env.cookie(P.root, 'administrator'), { slug: 'other-bot', scopes: ['moderation:read'] })).token;
    const url = '/api/agent/account-claims';
    expect((await env.app.inject({ method: 'GET', url, ...bearer(other) })).statusCode).toBe(401);
    expect((await env.app.inject({ method: 'GET', url, cookies: { cfp_session: staff } })).statusCode).toBe(401);
    expect((await env.app.inject({ method: 'GET', url, cookies: { cfp_session: await env.cookie(P.root, 'administrator') } })).statusCode).toBe(401);
    expect((await env.app.inject({ method: 'GET', url, cookies: { cfp_session: await env.cookie(P.oldie, 'user') } })).statusCode).toBe(401);
    expect((await env.app.inject({ method: 'GET', url })).statusCode).toBe(401);
  });

  it('does not let the scope reach the staff queue', async () => {
    const res = await env.app.inject({ method: 'GET', url: '/api/staff/account-claim/queue', ...bearer(token) });
    expect(res.statusCode).not.toBe(200);
    expect(res.body).not.toContain(SECRET);
  });

  it('lists open requests oldest first with only the allowed fields', async () => {
    const res = await env.app.inject({ method: 'GET', url: '/api/agent/account-claims', ...bearer(token) });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json<{ data: AgentItem[]; metadata: { count: number; timestamp: string } }>();
    expect(body.metadata.count).toBe(6);
    expect(body.data.map((d) => d.requestId)).toEqual([R.old, R.nobody, R.address, R.linked, R.gone, R.merge]);

    const allowed = ['requestId', 'type', 'submittedAt', 'claimedText', 'resolves', 'claimedPersonSlug', 'requesterGithubLogin'];
    for (const item of body.data) expect(Object.keys(item).sort()).toEqual([...allowed].sort());

    const by = new Map(body.data.map((d) => [d.requestId, d]));
    expect(by.get(R.old)).toEqual({
      requestId: R.old,
      type: 'pre-onboarding',
      submittedAt: CLAIMS[1]!['submittedAt'],
      claimedText: 'oldie',
      resolves: true,
      claimedPersonSlug: 'oldie',
      requesterGithubLogin: 'oldie-gh',
    });
    expect(by.get(R.nobody)).toMatchObject({ claimedText: 'Nobody-Here', resolves: false, claimedPersonSlug: null });
    expect(by.get(R.gone)).toMatchObject({ resolves: false, claimedPersonSlug: null });
    expect(by.get(R.merge)).toMatchObject({ type: 'post-onboarding-merge', resolves: true, claimedPersonSlug: 'merger', requesterGithubLogin: 'fresh-gh' });
    // A typed address is withheld, not passed through.
    expect(by.get(R.address)).toMatchObject({ claimedText: null, resolves: false });
  });

  it('carries no evidence, no address, no private-profile data and no person ids', async () => {
    const res = await env.app.inject({ method: 'GET', url: '/api/agent/account-claims', ...bearer(token) });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain(SECRET);
    expect(res.body).not.toMatch(/@/);
    expect(res.body).not.toMatch(/example\.org/);
    expect(res.body).not.toMatch(/evidence|email|reason|reviewed/i);
    for (const k of Object.values(P)) expect(res.body).not.toContain(fid(k));
    expect(res.body).not.toContain('5005');
  });

  it('keeps a deny note out of the public log, and puts an approve note in it', async () => {
    const deny = await env.app.inject({
      method: 'POST',
      url: `/api/staff/account-claim/${R.nobody}/deny`,
      cookies: { cfp_session: staff },
      payload: { reason: 'deny-note-marker' },
    });
    expect(deny.statusCode, deny.body).toBe(200);
    const approve = await env.app.inject({
      method: 'POST',
      url: `/api/staff/account-claim/${R.old}/approve`,
      cookies: { cfp_session: staff },
      payload: { reason: 'approve-note-marker' },
    });
    expect(approve.statusCode, approve.body).toBe(200);
    const log = await env.git('log', '--all', '--format=%B');
    expect(log).not.toContain('deny-note-marker');
    expect(log).toContain('Reason: approve-note-marker');

    // Decided requests leave both feeds.
    const res = await env.app.inject({ method: 'GET', url: '/api/agent/account-claims', ...bearer(token) });
    const ids = res.json<{ data: AgentItem[] }>().data.map((d) => d.requestId);
    expect(ids).not.toContain(R.old);
    expect(ids).not.toContain(R.nobody);
    expect((await staffQueue()).map((d) => d.requestId)).not.toContain(R.old);
  });
});
