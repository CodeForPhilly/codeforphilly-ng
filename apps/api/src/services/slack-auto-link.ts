/**
 * The automatic Slack link — specs/api/slack-link.md → Automatic link.
 *
 * The site links a person to a Slack user by itself when two independent
 * facts agree: the user Slack finds for the person's private-profile email
 * (`users.lookupByEmail`) has a handle exactly equal to the person's
 * `slackSamlNameId`, and is a full, active, human member of the configured
 * workspace. An agent never asserts a link.
 *
 * One person at a time, only when there is a reason (Slack SAML sign-in,
 * `/me`, the agent feed needing an admin's id); never a sweep. Calls are
 * budgeted site-wide and honour Slack's Retry-After; results are cached
 * per person. Nothing here throws to its caller: a failed lookup leaves
 * things as they were and never fails the request that triggered it.
 *
 * The email goes to Slack and nowhere else: never into a log line, an error
 * or a response. Log lines carry the person id and Slack's error string only.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { Person, PrivateProfile, SlackLink } from '@cfp/shared/schemas';

import { isAgentAccount } from '../auth/agent-grant.js';
import type { InMemoryState } from '../store/memory/state.js';
import type { PrivateStore } from '../store/private/interface.js';
import { SlackRateLimitedError, type SlackDirectory, type SlackDirectoryUser } from '../slack/directory.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const AUTO_LINK_CALLS_PER_MINUTE = 20;
export const NO_MATCH_TTL_MS = DAY;
export const ERROR_TTL_MS = 15 * MINUTE;
/** An automatic link older than this is re-checked when used, and always before a decision. */
export const REVERIFY_AFTER_MS = DAY;
/** An automatic link unverified this long is not used by the feed until a re-check succeeds. */
export const STALE_MAX_MS = 7 * DAY;
export const SIGN_IN_DELAY_MS = MINUTE;
export const ME_WAIT_MS = 1500;
export const FEED_ATTEMPTS_PER_REQUEST = 5;

export type AutoLinkOutcome =
  | 'off' // no token or workspace configured
  | 'skipped' // not eligible, cached, or over budget: Slack was not asked
  | 'linked'
  | 'no_match'
  | 'verified'
  | 'removed'
  | 'error'; // Slack failed or rate limited

/** How many Slack calls one request may still make. */
export interface AutoLinkBudget {
  left: number;
}

export function linkAge(link: SlackLink, now: number): number {
  return now - Date.parse(link.verifiedAt ?? link.linkedAt);
}

export class SlackAutoLinkService {
  readonly #state: InMemoryState;
  readonly #privateStore: PrivateStore;
  readonly #teamId: string | undefined;
  readonly #log: FastifyBaseLogger;
  #directory: SlackDirectory | null;
  /** Call times in the last minute, site-wide. */
  #calls: number[] = [];
  #backoffUntil = 0;
  /** personId → a cached negative result. */
  readonly #results = new Map<string, { kind: 'no_match' | 'error'; at: number }>();
  readonly #inflight = new Map<string, Promise<AutoLinkOutcome>>();
  readonly #timers = new Set<NodeJS.Timeout>();

  constructor(
    state: InMemoryState,
    privateStore: PrivateStore,
    opts: { teamId?: string | undefined; directory: SlackDirectory | null; log: FastifyBaseLogger },
  ) {
    this.#state = state;
    this.#privateStore = privateStore;
    this.#teamId = opts.teamId;
    this.#directory = opts.directory;
    this.#log = opts.log;
  }

  /** Swap the directory (tests use a fake; null turns the automatic link off). */
  useDirectory(directory: SlackDirectory | null): void {
    this.#directory = directory;
    this.#results.clear();
    this.#calls = [];
    this.#backoffUntil = 0;
  }

  get enabled(): boolean {
    return this.#directory !== null && this.#teamId !== undefined;
  }

  /** Cancel scheduled sign-in checks (app shutdown). */
  close(): void {
    for (const t of this.#timers) clearTimeout(t);
    this.#timers.clear();
  }

  /** Try to link a person who has no link. Never throws. */
  attempt(person: Person, opts: { budget?: AutoLinkBudget; now?: Date } = {}): Promise<AutoLinkOutcome> {
    return this.#once(person.id, () => this.#attempt(person, opts.budget, opts.now ?? new Date()));
  }

  /** Re-check an automatic link against Slack. Never throws. */
  reverify(person: Person, opts: { budget?: AutoLinkBudget; now?: Date } = {}): Promise<AutoLinkOutcome> {
    return this.#once(person.id, () => this.#reverify(person, opts.budget, opts.now ?? new Date()));
  }

  /**
   * For `/me`: try the automatic link when the person has none, waiting at
   * most `waitMs`; re-check a due automatic link in the background.
   */
  async refreshForSelf(person: Person, waitMs = ME_WAIT_MS): Promise<void> {
    if (!this.enabled) return;
    const profile = await this.#privateStore.getProfile(person.id);
    if (!profile) return;
    if (profile.slack) {
      if (profile.slack.via === 'auto' && linkAge(profile.slack, Date.now()) > REVERIFY_AFTER_MS) {
        void this.reverify(person);
      }
      return;
    }
    if (profile.slackAutoLinkOptOutAt || this.#cached(person.id, Date.now())) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      this.attempt(person),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, waitMs);
      }),
    ]);
    if (timer) clearTimeout(timer);
  }

  /**
   * The Slack user id the feed may carry for an admin, or null: links (or
   * re-checks) within the request's budget, and drops an automatic link
   * unverified for {@link STALE_MAX_MS}.
   */
  async slackIdForFeed(person: Person, budget: AutoLinkBudget, now: Date = new Date()): Promise<string | null> {
    let profile = await this.#privateStore.getProfile(person.id);
    if (!profile) return null;
    if (!profile.slack && this.enabled) {
      if ((await this.attempt(person, { budget, now })) === 'linked') profile = await this.#privateStore.getProfile(person.id);
    } else if (profile.slack?.via === 'auto' && linkAge(profile.slack, now.getTime()) > REVERIFY_AFTER_MS) {
      await this.reverify(person, { budget, now });
      profile = await this.#privateStore.getProfile(person.id);
    }
    const link = profile?.slack;
    if (!link || this.#teamId === undefined || link.teamId !== this.#teamId) return null;
    if (link.via === 'auto' && linkAge(link, now.getTime()) > STALE_MAX_MS) return null;
    return link.userId;
  }

  /**
   * Before an on-behalf decision: a code link stands; an automatic link must
   * have been verified within {@link REVERIFY_AFTER_MS}, re-checking it now
   * if not. False when it no longer matches (it is removed) or cannot be checked.
   */
  async freshForDecision(person: Person, now: Date = new Date()): Promise<boolean> {
    const link = (await this.#privateStore.getProfile(person.id))?.slack;
    if (!link) return false;
    if (link.via !== 'auto' || linkAge(link, now.getTime()) <= REVERIFY_AFTER_MS) return true;
    return (await this.reverify(person, { now })) === 'verified';
  }

  /**
   * At Slack SAML sign-in: forget any cached result and check about a minute
   * later (a first sign-in creates the Slack account only once Slack has
   * consumed the assertion).
   */
  scheduleAfterSignIn(personId: string, delayMs = SIGN_IN_DELAY_MS): void {
    if (!this.enabled) return;
    this.#results.delete(personId);
    const timer = setTimeout(() => {
      this.#timers.delete(timer);
      const person = this.#state.people.get(personId);
      if (person) void this.attempt(person);
    }, delayMs);
    timer.unref();
    this.#timers.add(timer);
  }

  // ---------------------------------------------------------------------------

  #once(personId: string, run: () => Promise<AutoLinkOutcome>): Promise<AutoLinkOutcome> {
    const running = this.#inflight.get(personId);
    if (running) return running;
    const p = run()
      .catch((err: unknown) => {
        this.#log.error({ err: err instanceof Error ? err.name : 'error', personId }, 'slack auto-link: unexpected failure');
        return 'error' as const;
      })
      .finally(() => this.#inflight.delete(personId));
    this.#inflight.set(personId, p);
    return p;
  }

  #cached(personId: string, t: number): boolean {
    const r = this.#results.get(personId);
    if (!r) return false;
    if (t - r.at < (r.kind === 'no_match' ? NO_MATCH_TTL_MS : ERROR_TTL_MS)) return true;
    this.#results.delete(personId);
    return false;
  }

  /** Who may be linked automatically at all. */
  #eligible(person: Person, profile: PrivateProfile | null): profile is PrivateProfile {
    return (
      profile !== null &&
      !person.deletedAt &&
      typeof person.slackSamlNameId === 'string' &&
      person.slackSamlNameId.length > 0 &&
      !isAgentAccount(this.#state, person.slug)
    );
  }

  /** Both facts agree, and the user is a full, active, human member of this workspace. */
  #matches(person: Person, user: SlackDirectoryUser | null): user is SlackDirectoryUser {
    return (
      user !== null &&
      user.name === person.slackSamlNameId &&
      user.team_id === this.#teamId &&
      user.deleted !== true &&
      user.is_bot !== true &&
      user.id !== 'USLACKBOT' &&
      user.is_restricted !== true &&
      user.is_ultra_restricted !== true
    );
  }

  /** Take one call from the site-wide budget (and the request's, if given). */
  #take(t: number, budget: AutoLinkBudget | undefined): boolean {
    if (t < this.#backoffUntil) return false;
    if (budget && budget.left <= 0) return false;
    this.#calls = this.#calls.filter((at) => t - at < MINUTE);
    if (this.#calls.length >= AUTO_LINK_CALLS_PER_MINUTE) return false;
    this.#calls.push(t);
    if (budget) budget.left -= 1;
    return true;
  }

  /** Ask Slack; null on not found, 'error' on failure (cached for the person). */
  async #lookup(personId: string, email: string, t: number): Promise<SlackDirectoryUser | null | 'error'> {
    try {
      return await this.#directory!.lookupUserByEmail(email);
    } catch (err) {
      if (err instanceof SlackRateLimitedError) {
        this.#backoffUntil = Date.now() + err.retryAfterSeconds * 1000;
        this.#log.warn({ retryAfter: err.retryAfterSeconds }, 'slack auto-link: rate limited by Slack');
      } else {
        const slackError = (err as { slackError?: unknown }).slackError;
        this.#log.warn({ personId, slackError: typeof slackError === 'string' ? slackError : 'unknown' }, 'slack auto-link: lookup failed');
      }
      this.#results.set(personId, { kind: 'error', at: t });
      return 'error';
    }
  }

  async #attempt(person: Person, budget: AutoLinkBudget | undefined, now: Date): Promise<AutoLinkOutcome> {
    if (!this.enabled) return 'off';
    const t = now.getTime();
    const profile = await this.#privateStore.getProfile(person.id);
    if (!this.#eligible(person, profile) || profile.slack || profile.slackAutoLinkOptOutAt) return 'skipped';
    if (this.#cached(person.id, t) || !this.#take(t, budget)) return 'skipped';

    const user = await this.#lookup(person.id, profile.email, t);
    if (user === 'error') return 'error';
    const teamId = this.#teamId!;
    if (!this.#matches(person, user)) {
      this.#results.set(person.id, { kind: 'no_match', at: t });
      return 'no_match';
    }
    const holder = this.#privateStore.findPersonIdBySlackUser(teamId, user.id);
    if (holder !== null && holder !== person.id) {
      this.#results.set(person.id, { kind: 'no_match', at: t });
      return 'no_match';
    }
    // Re-read: the profile may have changed while Slack answered.
    const fresh = await this.#privateStore.getProfile(person.id);
    if (!fresh || fresh.slack || fresh.slackAutoLinkOptOutAt || fresh.email !== profile.email) return 'skipped';
    const at = new Date().toISOString();
    await this.#privateStore.putProfile({
      ...fresh,
      slack: { teamId, userId: user.id, linkedAt: at, via: 'auto', verifiedAt: at },
      updatedAt: at,
    });
    this.#results.delete(person.id);
    this.#log.info({ personId: person.id }, 'slack auto-link: linked');
    return 'linked';
  }

  async #reverify(person: Person, budget: AutoLinkBudget | undefined, now: Date): Promise<AutoLinkOutcome> {
    const profile = await this.#privateStore.getProfile(person.id);
    const link = profile?.slack;
    if (!profile || !link || link.via !== 'auto') return 'skipped';
    if (!this.enabled || !this.#take(now.getTime(), budget)) return 'error';

    const user = await this.#lookup(person.id, profile.email, now.getTime());
    if (user === 'error') return 'error';
    const still =
      this.#eligible(person, profile) && this.#matches(person, user) && user.id === link.userId && link.teamId === this.#teamId;
    const fresh = await this.#privateStore.getProfile(person.id);
    const same = fresh?.slack && fresh.slack.userId === link.userId && fresh.slack.teamId === link.teamId && fresh.slack.via === 'auto';
    if (!fresh || !same) return 'skipped';
    const at = new Date().toISOString();
    if (still) {
      await this.#privateStore.putProfile({ ...fresh, slack: { ...fresh.slack!, verifiedAt: at }, updatedAt: at });
      return 'verified';
    }
    // No longer both facts: the link goes. Not an opt-out; a later match may link again.
    await this.#privateStore.putProfile({ ...fresh, slack: null, updatedAt: at });
    this.#results.set(person.id, { kind: 'no_match', at: now.getTime() });
    this.#log.info({ personId: person.id }, 'slack auto-link: re-check no longer matches; link removed');
    return 'removed';
  }
}
