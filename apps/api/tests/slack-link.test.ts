/**
 * Linking a site account to a Slack user (plans/slack-account-link.md,
 * specs/api/slack-link.md): one-time codes, the agent's redemption, the
 * refusals that must not reveal anything, disconnect, purge, the companion
 * rule at mint, and that no code or Slack id reaches the public store, a
 * commit or a log line.
 *
 * Every person, workspace and Slack id here is invented.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Writable } from 'node:stream';

import { afterEach, describe, expect, it } from 'vitest';

import {
  bearer,
  createAgent,
  fid,
  personRecord,
  privateProfile,
  startAgentTestEnv,
  type AgentTestEnv,
} from './helpers/agent-fixtures.js';
import { CODE_ALPHABET, normalizeCode } from '../src/services/slack-link.js';

const TEAM = 'TEXAMPLE01';
const P = { ada: 1, ben: 2, root: 3, sam: 4, noprof: 5 };
const U_ADA = 'UADA000001';
const U_OTHER = 'UOTHER0002';

function records() {
  return {
    people: [
      personRecord(P.ada, 'ada'),
      personRecord(P.ben, 'ben'),
      personRecord(P.root, 'root', { accountLevel: 'administrator' }),
      personRecord(P.sam, 'sam', { accountLevel: 'staff' }),
      personRecord(P.noprof, 'noprof'),
    ],
  };
}
const PROFILES = [P.ada, P.ben, P.root, P.sam].map((k) => privateProfile(fid(k), `p${k}@example.org`));

describe('slack account link', () => {
  let env: AgentTestEnv;
  let logs: string[];

  const start = async (extraEnv: Record<string, string> = { SLACK_TEAM_ID: TEAM }) => {
    logs = [];
    const stream = new Writable({
      write(chunk: Buffer, _enc, cb) {
        logs.push(chunk.toString('utf8'));
        cb();
      },
    });
    env = await startAgentTestEnv({
      records: records(),
      profiles: PROFILES,
      env: { ...extraEnv, SLACK_OPS_BOT_DM_URL: 'https://example.slack.com/app_redirect?channel=UBOT' },
      logger: { level: 'trace', stream },
    });
  };
  afterEach(async () => {
    await env?.close();
  });

  const as = async (n: number, level: 'user' | 'staff' | 'administrator' = 'user') => ({
    cookies: { cfp_session: await env.cookie(n, level) },
  });
  const issue = async (n: number) => env.app.inject({ method: 'POST', url: '/api/account/slack-link/code', ...(await as(n)) });
  const codeFor = async (n: number) => {
    const res = await issue(n);
    expect(res.statusCode, res.body).toBe(200);
    return res.json<{ data: { code: string; expiresAt: string; botDmUrl: string | null } }>().data;
  };
  const redeem = (token: string, payload: Record<string, unknown>) =>
    env.app.inject({ method: 'POST', url: '/api/agent/slack-links', ...bearer(token), payload });
  const me = async (n: number) =>
    (await env.app.inject({ method: 'GET', url: '/api/auth/me', ...(await as(n)) })).json<{
      data: { slack: { linked: boolean; linkedAt: string | null } | null };
    }>().data;
  const agentWith = async (scopes: string[], slug = 'example-bot') =>
    (await createAgent(env, (await as(P.root, 'administrator')).cookies.cfp_session, { slug, scopes })).token;
  const err = (res: { json: () => unknown }) => {
    const { code, message } = (res.json() as { error: { code: string; message: string } }).error;
    return { code, message };
  };

  describe('issuing a code', () => {
    it('returns an 8-character code from the unambiguous alphabet, ten minutes, and the bot DM link', async () => {
      await start();
      const before = Date.now();
      const data = await codeFor(P.ada);
      expect(data.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      for (const ch of data.code.replace('-', '')) expect(CODE_ALPHABET).toContain(ch);
      expect(data.code).not.toMatch(/[01OIL]/);
      const ttl = Date.parse(data.expiresAt) - before;
      expect(ttl).toBeGreaterThan(9.9 * 60_000);
      expect(ttl).toBeLessThanOrEqual(10 * 60_000 + 1000);
      expect(data.botDmUrl).toBe('https://example.slack.com/app_redirect?channel=UBOT');
    });

    it('matches case-insensitively with the hyphen optional', () => {
      expect(normalizeCode('k7qw-4mzp')).toBe('K7QW4MZP');
      expect(normalizeCode('K7QW4MZP')).toBe('K7QW4MZP');
      expect(normalizeCode('K7QW-4MZ0')).toBeNull();
      expect(normalizeCode('K7Q-4MZP')).toBeNull();
    });

    it('allows five codes per account per hour', async () => {
      await start();
      for (let i = 0; i < 5; i++) expect((await issue(P.ada)).statusCode).toBe(200);
      const sixth = await issue(P.ada);
      expect(sixth.statusCode).toBe(429);
      expect(sixth.headers['retry-after']).toBeDefined();
      // Another account is unaffected.
      expect((await issue(P.ben)).statusCode).toBe(200);
    });

    it('is refused to anonymous callers, agent grants and accounts with no private profile', async () => {
      await start();
      expect((await env.app.inject({ method: 'POST', url: '/api/account/slack-link/code' })).statusCode).toBe(401);
      const token = await agentWith(['slack:link']);
      const asAgent = await env.app.inject({ method: 'POST', url: '/api/account/slack-link/code', ...bearer(token) });
      expect(asAgent.statusCode).toBe(401);
      const noProfile = await issue(P.noprof);
      expect(noProfile.statusCode).toBe(422);
      expect(err(noProfile).code).toBe('no_private_profile');
    });

    it('refuses an agent account (422 agent_account)', async () => {
      await start();
      await agentWith(['slack:link']);
      const agent = env.app.inMemoryState.people.get(env.app.inMemoryState.personIdBySlug.get('example-bot')!)!;
      await expect(env.app.services.slackLinks.issue(agent)).rejects.toMatchObject({ code: 'agent_account' });
    });
  });

  describe('redeeming a code', () => {
    it('links the issuer once; reused, unknown and expired codes all answer the same 404 code_invalid', async () => {
      await start();
      const token = await agentWith(['slack:link']);
      expect((await me(P.ada)).slack).toEqual({ linked: false, linkedAt: null, via: null });

      const { code } = await codeFor(P.ada);
      const ok = await redeem(token, { code: code.toLowerCase().replace('-', ''), slackTeamId: TEAM, slackUserId: U_ADA });
      expect(ok.statusCode, ok.body).toBe(200);
      const data = ok.json<{ data: { personSlug: string; linkedAt: string } }>().data;
      expect(data.personSlug).toBe('ada');
      expect(await me(P.ada)).toMatchObject({ slack: { linked: true, linkedAt: data.linkedAt } });
      expect(JSON.stringify(await me(P.ada))).not.toContain(U_ADA);
      expect(env.app.store.private.findPersonIdBySlackUser(TEAM, U_ADA)).toBe(fid(P.ada));

      const reused = await redeem(token, { code, slackTeamId: TEAM, slackUserId: U_ADA });
      const unknown = await redeem(token, { code: 'ABCD-EFGH', slackTeamId: TEAM, slackUserId: U_ADA });
      const garbage = await redeem(token, { code: 'not a code', slackTeamId: TEAM, slackUserId: U_ADA });

      const svc = env.app.services.slackLinks;
      const ben = env.app.inMemoryState.people.get(fid(P.ben))!;
      const agent = env.app.inMemoryState.people.get(env.app.inMemoryState.personIdBySlug.get('example-bot')!)!;
      const old = await svc.issue(ben, new Date(Date.now() - 11 * 60_000));
      const expired = await svc.redeem(agent, { code: old.code, slackTeamId: TEAM, slackUserId: U_OTHER }).catch((e: unknown) => e);

      for (const res of [reused, unknown, garbage]) {
        expect(res.statusCode).toBe(404);
        expect(err(res)).toEqual(err(reused));
      }
      expect(err(reused).code).toBe('code_invalid');
      expect(expired).toMatchObject({ code: 'code_invalid', message: err(reused).message });
      expect((await me(P.ben)).slack?.linked).toBe(false);
    });

    it('a new code voids the earlier one', async () => {
      await start();
      const token = await agentWith(['slack:link']);
      const first = await codeFor(P.ada);
      const second = await codeFor(P.ada);
      expect((await redeem(token, { code: first.code, slackTeamId: TEAM, slackUserId: U_ADA })).statusCode).toBe(404);
      expect((await redeem(token, { code: second.code, slackTeamId: TEAM, slackUserId: U_ADA })).statusCode).toBe(200);
    });

    it('a Slack user linked to one account cannot be linked to another; disconnect frees it and the code still works', async () => {
      await start();
      const token = await agentWith(['slack:link']);
      const a = await codeFor(P.ada);
      expect((await redeem(token, { code: a.code, slackTeamId: TEAM, slackUserId: U_ADA })).statusCode).toBe(200);

      const b = await codeFor(P.ben);
      const conflict = await redeem(token, { code: b.code, slackTeamId: TEAM, slackUserId: U_ADA });
      expect(conflict.statusCode).toBe(409);
      expect(err(conflict).code).toBe('slack_user_linked');

      const del = await env.app.inject({ method: 'DELETE', url: '/api/account/slack-link', ...(await as(P.ada)) });
      expect(del.statusCode).toBe(204);
      expect((await me(P.ada)).slack).toEqual({ linked: false, linkedAt: null, via: null });
      expect(env.app.store.private.findPersonIdBySlackUser(TEAM, U_ADA)).toBeNull();
      // Disconnecting again is not an error.
      expect((await env.app.inject({ method: 'DELETE', url: '/api/account/slack-link', ...(await as(P.ada)) })).statusCode).toBe(204);

      const retry = await redeem(token, { code: b.code, slackTeamId: TEAM, slackUserId: U_ADA });
      expect(retry.statusCode, retry.body).toBe(200);
      expect(env.app.store.private.findPersonIdBySlackUser(TEAM, U_ADA)).toBe(fid(P.ben));
    });

    it('a new link replaces the old one on the same account', async () => {
      await start();
      const token = await agentWith(['slack:link']);
      expect((await redeem(token, { code: (await codeFor(P.ada)).code, slackTeamId: TEAM, slackUserId: U_ADA })).statusCode).toBe(200);
      expect((await redeem(token, { code: (await codeFor(P.ada)).code, slackTeamId: TEAM, slackUserId: U_OTHER })).statusCode).toBe(200);
      expect(env.app.store.private.findPersonIdBySlackUser(TEAM, U_ADA)).toBeNull();
      expect(env.app.store.private.findPersonIdBySlackUser(TEAM, U_OTHER)).toBe(fid(P.ada));
    });

    it('refuses another workspace (422), and every redemption when no workspace is configured', async () => {
      await start();
      const token = await agentWith(['slack:link']);
      const { code } = await codeFor(P.ada);
      const wrong = await redeem(token, { code, slackTeamId: 'TOTHER0001', slackUserId: U_ADA });
      expect(wrong.statusCode).toBe(422);
      // The code was not spent on the wrong workspace.
      expect((await redeem(token, { code, slackTeamId: TEAM, slackUserId: U_ADA })).statusCode).toBe(200);
      await env.close();

      await start({});
      const token2 = await agentWith(['slack:link']);
      const c2 = await codeFor(P.ada);
      expect((await redeem(token2, { code: c2.code, slackTeamId: TEAM, slackUserId: U_ADA })).statusCode).toBe(422);
    });

    it('needs a grant with slack:link: other grants, staff and anonymous callers get 401', async () => {
      await start();
      const { code } = await codeFor(P.ada);
      const payload = { code, slackTeamId: TEAM, slackUserId: U_ADA };
      const modOnly = await agentWith(['moderation:read'], 'mod-bot');
      expect((await redeem(modOnly, payload)).statusCode).toBe(401);
      const asStaff = await env.app.inject({ method: 'POST', url: '/api/agent/slack-links', ...(await as(P.sam, 'staff')), payload });
      expect(asStaff.statusCode).toBe(401);
      expect((await env.app.inject({ method: 'POST', url: '/api/agent/slack-links', payload })).statusCode).toBe(401);
      // A bad body from a caller without the scope still gets 401, not a validation hint.
      expect((await redeem(modOnly, { nope: true })).statusCode).toBe(401);
      expect((await me(P.ada)).slack?.linked).toBe(false);
    });

    it('locks an agent out for an hour after ten failed redemptions, even for a valid code', async () => {
      await start();
      const token = await agentWith(['slack:link']);
      const { code } = await codeFor(P.ada);
      for (let i = 0; i < 10; i++) {
        const res = await redeem(token, { code: `ZZZZ-ZZZ${'ABCDEFGHJK'[i]}`, slackTeamId: TEAM, slackUserId: U_ADA });
        expect(res.statusCode).toBe(404);
      }
      const eleventh = await redeem(token, { code, slackTeamId: TEAM, slackUserId: U_ADA });
      expect(eleventh.statusCode).toBe(429);
      expect(Number(eleventh.headers['retry-after'])).toBeGreaterThan(3500);
      expect((await me(P.ada)).slack?.linked).toBe(false);

      // An hour later the lock lifts.
      const svc = env.app.services.slackLinks;
      const agent = env.app.inMemoryState.people.get(env.app.inMemoryState.personIdBySlug.get('example-bot')!)!;
      const later = new Date(Date.now() + 61 * 60_000);
      const ada = env.app.inMemoryState.people.get(fid(P.ada))!;
      const fresh = await svc.issue(ada, later);
      await expect(svc.redeem(agent, { code: fresh.code, slackTeamId: TEAM, slackUserId: U_ADA }, later)).resolves.toMatchObject({
        personSlug: 'ada',
      });
    });
  });

  it('purging the person removes the link', async () => {
    await start();
    const token = await agentWith(['slack:link']);
    expect((await redeem(token, { code: (await codeFor(P.ben)).code, slackTeamId: TEAM, slackUserId: U_OTHER })).statusCode).toBe(200);
    const purge = await env.app.inject({ method: 'POST', url: '/api/people/ben/purge', ...(await as(P.root, 'administrator')) });
    expect(purge.statusCode, purge.body).toBe(204);
    expect(env.app.store.private.findPersonIdBySlackUser(TEAM, U_OTHER)).toBeNull();
    const raw = await readFile(join(env.privatePath, 'profiles.jsonl'), 'utf8');
    expect(raw).not.toContain(U_OTHER);
  });

  it('no code or Slack id reaches the public store, a commit or a log line; the link sits on the private profile only', async () => {
    await start();
    const token = await agentWith(['slack:link']);
    const { code } = await codeFor(P.ada);
    expect((await redeem(token, { code, slackTeamId: TEAM, slackUserId: U_ADA })).statusCode).toBe(200);
    await redeem(token, { code, slackTeamId: TEAM, slackUserId: U_ADA }); // a failure is logged too
    await me(P.ada);

    const history = await env.git('log', '--all', '-p', '--format=%H%n%B');
    const canonical = code.replace('-', '');
    for (const secret of [code, canonical, U_ADA]) {
      expect(history).not.toContain(secret);
      expect(logs.join('')).not.toContain(secret);
    }
    expect(logs.length).toBeGreaterThan(0);
    const raw = await readFile(join(env.privatePath, 'profiles.jsonl'), 'utf8');
    expect(raw).toContain(U_ADA);
    expect(raw).not.toContain(canonical);
  });

  it('minting projects:applications:decide needs projects:applications:read and slack:link', async () => {
    await start();
    const adminCookie = (await as(P.root, 'administrator')).cookies.cfp_session;
    const mint = (scopes: string[], slug: string) =>
      env.app.inject({
        method: 'POST',
        url: '/api/admin/agents',
        cookies: { cfp_session: adminCookie },
        payload: { slug, fullName: `Example ${slug}`, bio: 'An AI ops bot run by the test suite.', grant: { label: 'test', scopes } },
      });
    for (const [i, scopes] of [
      ['projects:applications:decide'],
      ['projects:applications:decide', 'projects:applications:read'],
      ['projects:applications:decide', 'slack:link'],
    ].entries()) {
      const res = await mint(scopes, `bad-bot-${i}`);
      expect(res.statusCode, res.body).toBe(422);
      expect(res.body).toContain('projects:applications:decide requires');
    }
    const good = await mint(['projects:applications:decide', 'projects:applications:read', 'slack:link'], 'good-bot');
    expect(good.statusCode, good.body).toBe(201);
  });
});
