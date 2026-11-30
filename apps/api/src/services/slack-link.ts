/**
 * The Slack account link — specs/api/slack-link.md.
 *
 * A signed-in member asks for a one-time code; the ops bot redeems it with
 * the Slack user who sent it in a DM. Both sides are proven: the site knew
 * who was signed in when it issued the code, and Slack knows who sent it.
 *
 * Codes are held in memory only, as SHA-256 hashes, for ten minutes, and are
 * redeemable once. They are never written to either store, a commit or a log
 * line; a restart drops them. The link itself is `PrivateProfile.slack`.
 *
 * Every way a code can fail (unknown, expired, used, or its issuer gone)
 * answers the same `404 code_invalid`, so the endpoint tells a guesser
 * nothing about which accounts or Slack users exist. Ten such failures in an
 * hour lock an agent out for an hour.
 */
import { createHash, randomInt } from 'node:crypto';

import type { Person, PrivateProfile } from '@cfp/shared/schemas';

import { isAgentAccount } from '../auth/agent-grant.js';
import { ApiNotFoundError, ApiValidationError, ConflictError, RateLimitedError } from '../lib/errors.js';
import type { InMemoryState } from '../store/memory/state.js';
import type { PrivateStore } from '../store/private/interface.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

export const CODE_TTL_MS = 10 * MINUTE;
export const CODES_PER_HOUR = 5;
export const FAILED_REDEMPTIONS_PER_HOUR = 10;
export const REDEMPTION_LOCKOUT_MS = HOUR;

/** No 0/O, no 1/I/L. */
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 8;

const SLACK_ID = /^[A-Z0-9]{2,32}$/;

/** A fresh code, shown as two groups of four: `K7QW-4MZP`. */
export function generateCode(): string {
  let raw = '';
  for (let i = 0; i < CODE_LENGTH; i++) raw += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

/** The canonical form of a typed code (upper case, no hyphen or spaces), or null if it cannot be one. */
export function normalizeCode(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const s = input.replace(/[\s-]/g, '').toUpperCase();
  if (s.length !== CODE_LENGTH) return null;
  for (const ch of s) if (!CODE_ALPHABET.includes(ch)) return null;
  return s;
}

function hashCode(canonical: string): string {
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/** What `GET /api/auth/me` reports to the person themselves: never the Slack user id. */
export function slackStatus(
  profile: PrivateProfile | null,
): { linked: boolean; linkedAt: string | null; via: 'auto' | 'code' | null } {
  return profile?.slack
    ? { linked: true, linkedAt: profile.slack.linkedAt, via: profile.slack.via ?? 'code' }
    : { linked: false, linkedAt: null, via: null };
}

interface PendingCode {
  readonly personId: string;
  readonly expiresAt: number;
}

export interface SlackLinkConfig {
  /** The workspace the site serves; unset, every redemption is refused. */
  readonly teamId?: string | undefined;
  readonly botDmUrl?: string | undefined;
}

export class SlackLinkService {
  readonly #state: InMemoryState;
  readonly #privateStore: PrivateStore;
  readonly #config: SlackLinkConfig;
  /** sha256(code) → who issued it, until when. */
  readonly #codes = new Map<string, PendingCode>();
  /** personId → the hash of their one live code. */
  readonly #latest = new Map<string, string>();
  /** personId → when they asked for codes in the last hour. */
  readonly #issued = new Map<string, number[]>();
  /** agent slug → failed redemptions in the last hour. */
  readonly #failures = new Map<string, number[]>();
  /** agent slug → refused until. */
  readonly #lockedUntil = new Map<string, number>();
  /** Redemptions run one at a time, so two cannot link one Slack user to two accounts. */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(state: InMemoryState, privateStore: PrivateStore, config: SlackLinkConfig) {
    this.#state = state;
    this.#privateStore = privateStore;
    this.#config = config;
  }

  /** POST /api/account/slack-link/code — a fresh code; any earlier one for the person is void. */
  async issue(person: Person, now: Date = new Date()): Promise<{ code: string; expiresAt: string; botDmUrl: string | null }> {
    if (isAgentAccount(this.#state, person.slug)) {
      throw new ApiValidationError('An agent account cannot link a Slack user', { person: 'agent_account' }, 'agent_account');
    }
    if (!(await this.#privateStore.getProfile(person.id))) {
      throw new ApiValidationError(
        'This account has no private profile to hold a Slack link',
        { person: 'no_private_profile' },
        'no_private_profile',
      );
    }
    const t = now.getTime();
    this.#sweep(t);
    const recent = (this.#issued.get(person.id) ?? []).filter((at) => t - at < HOUR);
    if (recent.length >= CODES_PER_HOUR) {
      throw new RateLimitedError(Math.max(1, Math.ceil((recent[0]! + HOUR - t) / 1000)));
    }
    recent.push(t);
    this.#issued.set(person.id, recent);

    this.#void(person.id);
    let code: string;
    let hash: string;
    do {
      code = generateCode();
      hash = hashCode(normalizeCode(code)!);
    } while (this.#codes.has(hash));
    const expiresAt = t + CODE_TTL_MS;
    this.#codes.set(hash, { personId: person.id, expiresAt });
    this.#latest.set(person.id, hash);
    return { code, expiresAt: new Date(expiresAt).toISOString(), botDmUrl: this.#config.botDmUrl ?? null };
  }

  /** POST /api/agent/slack-links — link the code's issuer to the Slack user who sent it. */
  redeem(
    agent: Person,
    input: { code?: unknown; slackTeamId?: unknown; slackUserId?: unknown },
    now: Date = new Date(),
  ): Promise<{ personSlug: string; linkedAt: string }> {
    const run = this.#queue.then(() => this.#redeem(agent, input, now));
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #redeem(
    agent: Person,
    input: { code?: unknown; slackTeamId?: unknown; slackUserId?: unknown },
    now: Date,
  ): Promise<{ personSlug: string; linkedAt: string }> {
    const t = now.getTime();
    const locked = this.#lockedUntil.get(agent.slug);
    if (locked !== undefined) {
      if (locked > t) throw new RateLimitedError(Math.max(1, Math.ceil((locked - t) / 1000)));
      this.#lockedUntil.delete(agent.slug);
      this.#failures.delete(agent.slug);
    }

    const teamId = this.#config.teamId;
    if (!teamId || input.slackTeamId !== teamId) {
      throw new ApiValidationError('slackTeamId is not the workspace this site serves', { slackTeamId: 'wrong_workspace' });
    }
    if (typeof input.slackUserId !== 'string' || !SLACK_ID.test(input.slackUserId)) {
      throw new ApiValidationError('slackUserId must be a Slack user id', { slackUserId: 'invalid' });
    }
    const userId = input.slackUserId;

    this.#sweep(t);
    const canonical = normalizeCode(input.code);
    const hash = canonical ? hashCode(canonical) : null;
    const pending = hash ? this.#codes.get(hash) : undefined;
    const person = pending ? this.#state.people.get(pending.personId) : undefined;
    const profile = person ? await this.#privateStore.getProfile(person.id) : null;
    if (!hash || !pending || pending.expiresAt <= t || !person || !profile) {
      if (hash && pending) this.#void(pending.personId);
      this.#fail(agent.slug, t);
      throw new ApiNotFoundError('That code is not valid', 'code_invalid');
    }

    const holder = this.#privateStore.findPersonIdBySlackUser(teamId, userId);
    if (holder !== null && holder !== person.id) {
      // The code is not consumed: it works once the other account disconnects.
      throw new ConflictError('That Slack user is linked to a different account', 'slack_user_linked');
    }

    this.#void(person.id);
    const linkedAt = now.toISOString();
    // A new link replaces any old one on this account (one Slack user per account).
    // Reconnecting by code is on purpose: it clears any opt-out of the automatic link.
    await this.#privateStore.putProfile({
      ...profile,
      slack: { teamId, userId, linkedAt, via: 'code', verifiedAt: linkedAt },
      slackAutoLinkOptOutAt: null,
      updatedAt: linkedAt,
    });
    return { personSlug: person.slug, linkedAt };
  }

  /**
   * DELETE /api/account/slack-link — clear the caller's link and record the
   * opt-out, so the automatic link never re-links them (slack-link.md → Opt-out).
   */
  async unlink(person: Person, now: Date = new Date()): Promise<void> {
    const profile = await this.#privateStore.getProfile(person.id);
    if (!profile) return;
    if (!profile.slack && profile.slackAutoLinkOptOutAt) return;
    const at = now.toISOString();
    await this.#privateStore.putProfile({ ...profile, slack: null, slackAutoLinkOptOutAt: at, updatedAt: at });
  }

  /** Drop a person's live code. */
  #void(personId: string): void {
    const hash = this.#latest.get(personId);
    if (hash) this.#codes.delete(hash);
    this.#latest.delete(personId);
  }

  #fail(agentSlug: string, t: number): void {
    const recent = (this.#failures.get(agentSlug) ?? []).filter((at) => t - at < HOUR);
    recent.push(t);
    this.#failures.set(agentSlug, recent);
    if (recent.length >= FAILED_REDEMPTIONS_PER_HOUR) this.#lockedUntil.set(agentSlug, t + REDEMPTION_LOCKOUT_MS);
  }

  /** Forget expired codes and stale counters. */
  #sweep(t: number): void {
    for (const [hash, c] of this.#codes) {
      if (c.expiresAt <= t) {
        this.#codes.delete(hash);
        if (this.#latest.get(c.personId) === hash) this.#latest.delete(c.personId);
      }
    }
    for (const [id, times] of this.#issued) if (times.every((at) => t - at >= HOUR)) this.#issued.delete(id);
  }
}
