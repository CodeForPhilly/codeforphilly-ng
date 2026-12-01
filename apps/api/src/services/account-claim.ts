/**
 * Account-claim service.
 *
 * The legacy-account claim flow per specs/api/account-claim.md and
 * specs/behaviors/account-migration.md. Three identity proofs map to three
 * write paths:
 *
 *   A. Email-match  → confirm(personId)          — auto-claim
 *   B. Password     → byPassword(slug, password) — auto-claim after verify
 *   C. Staff review → requestStaffReview(...)    — queued for admin
 *
 * Plus the post-onboarding merge path, which always goes through staff.
 *
 * All write paths run inside `store.transact` so the public commit and
 * private mutation land together; the dual-store atomicity guarantees from
 * specs/behaviors/private-storage.md apply.
 */
import {
  EventRsvpSchema,
  PersonSchema,
  PrivateProfileSchema,
  ProjectMembershipSchema,
  SlugHistorySchema,
  type AccountClaimRequest,
  type EventRsvp,
  type HelpWantedRole,
  type Person,
  type PrivateProfile,
  type ProjectBuzz,
  type ProjectMembership,
  type ProjectUpdate,
  type SlugHistory,
} from '@cfp/shared/schemas';
import { uuidv7 } from 'uuidv7';
import type { DualStoreTx } from '../store/store.js';
import { rsvpKey, type InMemoryState } from '../store/memory/state.js';
import { StateApply } from '../store/state-apply.js';
import type { PrivateStore } from '../store/private/index.js';
import type {
  ClaimPendingClaims,
  GhIdentitySnapshot,
} from '../auth/jwt.js';
import { verifyLegacyPassword } from '../auth/legacy-password.js';
import { isAgentAccount } from '../auth/agent-grant.js';
import { GitHubAccountService } from './github-account.js';
import { membershipOf, membershipsOfPerson } from './memberships.js';
import type { ResolvedGitHubIdentity } from '../auth/github-client.js';

const SLUG_HISTORY_TTL_DAYS = 90;

/** How far along a record is: admin > member > applicant > follower. */
function membershipRank(m: ProjectMembership): number {
  if (m.state === 'member') return m.isAdmin ? 3 : 2;
  return m.state === 'applicant' ? 1 : 0;
}

function nowIso(): string {
  return new Date().toISOString();
}

function expiresInDays(days: number): string {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

export interface CandidateSummary {
  readonly personId: string;
  readonly slug: string;
  readonly fullName: string;
  readonly memberOfCount: number;
  readonly lastActiveAt: string;
  readonly matchedVia: ReadonlyArray<'email' | 'username'>;
  readonly matchedEmail: string | null;
}

export interface CandidatesPayload {
  readonly ghLogin: string;
  readonly ghName: string | null;
  readonly candidates: CandidateSummary[];
}

export interface ClaimSuccessResult {
  readonly person: Person;
  readonly stateApply: StateApply;
}

/** Result of `confirm` and `byPassword` — used by the route to issue session. */
export type AutoClaimResult = ClaimSuccessResult;

/** Result of `decline` — fresh Person + PrivateProfile created. */
export type DeclineResult = ClaimSuccessResult;

export interface StaffApproveResult {
  readonly request: AccountClaimRequest;
  readonly person: Person | null;
  readonly stateApply: StateApply;
  /** Set only when the approval is a post-onboarding merge. */
  readonly mergeApply?: MergeApply;
}

export interface StaffDenyResult {
  readonly request: AccountClaimRequest;
}

/** The claimed member as a reviewer sees it (specs/api/account-claim.md → staff queue). */
export interface ClaimedPersonFacts {
  readonly slug: string;
  readonly fullName: string;
  readonly createdAt: string;
  /** Carried over from the old site (`legacyId` set). */
  readonly imported: boolean;
  /** The GitHub login the member is already linked to, or null. */
  readonly githubLogin: string | null;
  readonly memberOfCount: number;
  readonly isAgent: boolean;
}

/** One row of GET /api/staff/account-claim/queue. Staff only: carries the evidence. */
export interface StaffQueueItem {
  readonly requestId: string;
  readonly type: AccountClaimRequest['type'];
  readonly claimedSlug: string;
  readonly claimedPersonId: string | null;
  readonly claimedPerson: ClaimedPersonFacts | null;
  readonly requesterGithubLogin: string;
  readonly requesterPersonId: string | null;
  readonly requesterPerson: { slug: string; fullName: string; createdAt: string } | null;
  readonly evidence: string;
  readonly submittedAt: string;
}

/**
 * One row of GET /api/agent/account-claims: what an alert needs and nothing
 * private. Built field by field; never spread from a request record.
 */
export interface AgentClaimItem {
  readonly requestId: string;
  readonly type: AccountClaimRequest['type'];
  readonly submittedAt: string;
  /** The typed text, only when it has the shape of a username. */
  readonly claimedText: string | null;
  readonly resolves: boolean;
  readonly claimedPersonSlug: string | null;
  readonly requesterGithubLogin: string;
}

/** Username shape (specs/behaviors/slug-handles.md), any case: what may leave the site as typed. */
const USERNAME_SHAPE = /^[a-z0-9][a-z0-9-]{1,49}$/i;

/** Reconstruct a ResolvedGitHubIdentity from the claim-pending JWT claims. */
export function ghIdentityFromClaim(claims: ClaimPendingClaims): ResolvedGitHubIdentity {
  const id = Number(claims.sub);
  if (!Number.isFinite(id) || id <= 0) {
    throw new Error('Invalid GitHub id in claim JWT');
  }
  // The claim-pending JWT only carries email *strings*, not the full
  // {primary,verified} tuples we get from /user/emails. By construction every
  // email in the JWT was verified at OAuth time, so we reconstruct flags.
  const emails = claims.ghEmails.map((email, idx) => ({
    email,
    primary: idx === 0,
    verified: true,
  }));
  return {
    id,
    login: claims.ghLogin,
    name: claims.ghName,
    emails,
    primaryEmail: emails[0]?.email ?? null,
  };
}

/** Reconstruct a GhIdentitySnapshot from the claim-pending JWT claims. */
export function ghSnapshotFromClaim(claims: ClaimPendingClaims): GhIdentitySnapshot {
  return {
    ghId: claims.sub,
    ghLogin: claims.ghLogin,
    ghName: claims.ghName,
    ghEmails: claims.ghEmails,
  };
}

export class AccountClaimService {
  readonly #state: InMemoryState;
  readonly #privateStore: PrivateStore;
  readonly #githubAccount: GitHubAccountService;

  constructor(
    state: InMemoryState,
    privateStore: PrivateStore,
    githubAccount: GitHubAccountService,
  ) {
    this.#state = state;
    this.#privateStore = privateStore;
    this.#githubAccount = githubAccount;
  }

  /**
   * Build candidate summaries for the candidate IDs carried in a claim JWT.
   * Skips any IDs that no longer resolve (deleted) or that have since been
   * claimed by another GitHub identity (race).
   */
  async buildCandidateSummaries(claims: ClaimPendingClaims): Promise<CandidatesPayload> {
    const verifiedEmails = new Set(claims.ghEmails.map((e) => e.toLowerCase()));
    const usernameSlug = claims.ghLogin.toLowerCase();
    const candidates: CandidateSummary[] = [];

    for (const personId of claims.candidates) {
      const person = this.#state.people.get(personId);
      if (!person || person.deletedAt || person.githubUserId) continue;
      if (isAgentAccount(this.#state, person.slug)) continue;

      const profile = await this.#privateStore.getProfile(personId);
      const matchedEmail =
        profile && verifiedEmails.has(profile.email.toLowerCase()) ? profile.email : null;
      const usernameMatch = person.slug.toLowerCase() === usernameSlug;
      const matchedVia: Array<'email' | 'username'> = [];
      if (matchedEmail) matchedVia.push('email');
      if (usernameMatch) matchedVia.push('username');
      if (matchedVia.length === 0) continue;

      candidates.push({
        personId: person.id,
        slug: person.slug,
        fullName: person.fullName,
        memberOfCount: membershipsOfPerson(this.#state, person.slug).filter((m) => m.state === 'member').length,
        lastActiveAt: person.updatedAt,
        matchedVia,
        matchedEmail,
      });
    }

    return {
      ghLogin: claims.ghLogin,
      ghName: claims.ghName,
      candidates,
    };
  }

  /**
   * Confirm an email-match candidate. The candidate must be in the JWT's
   * candidate set AND have a verified GitHub email matching its PrivateProfile.
   * Username-only matches throw `email_match_required` — those must use
   * by-password or staff-review.
   */
  async confirm(
    tx: DualStoreTx,
    claims: ClaimPendingClaims,
    personId: string,
  ): Promise<
    | { ok: true; result: AutoClaimResult }
    | { ok: false; code: 'not_a_candidate' | 'email_match_required' | 'already_claimed' }
  > {
    if (!claims.candidates.includes(personId)) {
      return { ok: false, code: 'not_a_candidate' };
    }
    const person = this.#state.people.get(personId);
    if (!person || person.deletedAt || isAgentAccount(this.#state, person.slug)) {
      return { ok: false, code: 'not_a_candidate' };
    }
    if (person.githubUserId) {
      return { ok: false, code: 'already_claimed' };
    }

    const profile = await this.#privateStore.getProfile(personId);
    const verifiedEmails = new Set(claims.ghEmails.map((e) => e.toLowerCase()));
    if (!profile || !verifiedEmails.has(profile.email.toLowerCase())) {
      return { ok: false, code: 'email_match_required' };
    }

    const identity = ghIdentityFromClaim(claims);
    const primaryEmail = identity.primaryEmail ?? identity.emails[0]?.email ?? null;
    if (!primaryEmail) {
      // Should not happen — OAuth callback would have rejected this — but
      // guard anyway so we never silently drop an email refresh.
      return { ok: false, code: 'email_match_required' };
    }

    const claimed = await this.#linkLegacyPerson(tx, person, identity, primaryEmail, profile);
    return { ok: true, result: claimed };
  }

  /**
   * Decline all candidates: create a brand-new Person + PrivateProfile per the
   * github-oauth "create-fresh" path. Legacy candidates remain available for
   * someone else to claim.
   */
  async decline(tx: DualStoreTx, claims: ClaimPendingClaims): Promise<DeclineResult> {
    const identity = ghIdentityFromClaim(claims);
    const primaryEmail = identity.primaryEmail ?? identity.emails[0]?.email;
    if (!primaryEmail) {
      throw new Error('Cannot decline without a verified GitHub email');
    }
    const created = await this.#githubAccount.createFresh(tx, identity, primaryEmail);
    return { person: created.person, stateApply: created.stateApply };
  }

  /**
   * Verify legacy username + password and, on match, claim the candidate.
   *
   * Returns a uniform `invalid` for "no such slug," "already-claimed,"
   * "no credential on file," "wrong password," or unknown hash format
   * (the last case is logged separately via the caller, since we still
   * want a uniform user-visible response).
   */
  async byPassword(
    tx: DualStoreTx,
    claims: ClaimPendingClaims,
    slug: string,
    password: string,
  ): Promise<
    | { ok: true; result: AutoClaimResult }
    | { ok: false; code: 'invalid'; reason: 'no_slug' | 'already_claimed' | 'no_credential' | 'wrong_password' }
  > {
    const personId = this.#state.personIdBySlug.get(slug.toLowerCase());
    if (!personId) {
      return { ok: false, code: 'invalid', reason: 'no_slug' };
    }
    const person = this.#state.people.get(personId);
    if (!person || person.deletedAt || isAgentAccount(this.#state, person.slug)) {
      return { ok: false, code: 'invalid', reason: 'no_slug' };
    }
    if (person.githubUserId) {
      return { ok: false, code: 'invalid', reason: 'already_claimed' };
    }

    const cred = await this.#privateStore.getLegacyPassword(person.id);
    if (!cred) {
      return { ok: false, code: 'invalid', reason: 'no_credential' };
    }

    // verifyLegacyPassword collapses wrong-password, unknown-format,
    // and internal errors into a uniform `{ valid: false }` per
    // specs/behaviors/password-hash-rotation.md — the byPassword path
    // surfaces this as `wrong_password` and the route translates to
    // the uniform `claim_credentials_invalid` user-facing response.
    const verifyResult = await verifyLegacyPassword(password, cred.passwordHash);
    if (!verifyResult.valid) {
      return { ok: false, code: 'invalid', reason: 'wrong_password' };
    }

    const identity = ghIdentityFromClaim(claims);
    const primaryEmail = identity.primaryEmail ?? identity.emails[0]?.email ?? null;
    if (!primaryEmail) {
      // Same guard as confirm()
      return { ok: false, code: 'invalid', reason: 'wrong_password' };
    }

    const profile = await this.#privateStore.getProfile(person.id);
    const claimed = await this.#linkLegacyPerson(tx, person, identity, primaryEmail, profile);
    return { ok: true, result: claimed };
  }

  /**
   * Create an open AccountClaimRequest. Always succeeds (anti-enumeration):
   * the response is identical whether or not the claimed slug exists.
   */
  async requestStaffReview(
    tx: DualStoreTx,
    claims: ClaimPendingClaims,
    claimedSlug: string,
    evidence: string,
  ): Promise<{ request: AccountClaimRequest }> {
    const personId = this.#state.personIdBySlug.get(claimedSlug.toLowerCase()) ?? null;
    const request: AccountClaimRequest = {
      id: uuidv7(),
      type: 'pre-onboarding',
      claimedPersonId: personId,
      claimedSlug,
      requesterGithubLogin: claims.ghLogin,
      requesterGithubId: Number(claims.sub),
      requesterPersonId: null,
      evidence,
      status: 'open',
      submittedAt: nowIso(),
      reviewedAt: null,
      reviewedBy: null,
      reviewedReason: null,
    };
    tx.private.putClaimRequest(request);
    return { request };
  }

  /**
   * Post-onboarding search: signed-in user looks for their own legacy account.
   * Anti-enumeration: returns 0 or 1 candidate; nothing reveals which slugs
   * exist beyond what the user themselves typed.
   */
  async legacySearch(q: string, requesterPersonId: string): Promise<CandidateSummary | null> {
    const trimmed = q.trim().toLowerCase();
    if (!trimmed) return null;

    let personId: string | null;
    let matchedVia: Array<'email' | 'username'> = [];
    let matchedEmail: string | null = null;

    if (trimmed.includes('@')) {
      personId = await this.#privateStore.findPersonIdByEmail(trimmed);
      if (personId) {
        matchedVia = ['email'];
        const p = await this.#privateStore.getProfile(personId);
        matchedEmail = p?.email ?? null;
      }
    } else {
      personId = this.#state.personIdBySlug.get(trimmed) ?? null;
      if (personId) matchedVia = ['username'];
    }
    if (!personId) return null;
    if (personId === requesterPersonId) return null;

    const person = this.#state.people.get(personId);
    if (!person || person.deletedAt || person.githubUserId) return null;
    if (isAgentAccount(this.#state, person.slug)) return null;

    return {
      personId: person.id,
      slug: person.slug,
      fullName: person.fullName,
      memberOfCount: membershipsOfPerson(this.#state, person.slug).filter((m) => m.state === 'member').length,
      lastActiveAt: person.updatedAt,
      matchedVia,
      matchedEmail,
    };
  }

  /**
   * Post-onboarding staff-review submission. The requester is a signed-in user
   * who realized later they had a legacy account. Approval triggers the merge.
   */
  async legacyRequest(
    tx: DualStoreTx,
    requester: Person,
    requesterGithubId: number,
    claimedSlug: string,
    evidence: string,
  ): Promise<{ request: AccountClaimRequest }> {
    const personId = this.#state.personIdBySlug.get(claimedSlug.toLowerCase()) ?? null;
    const request: AccountClaimRequest = {
      id: uuidv7(),
      type: 'post-onboarding-merge',
      claimedPersonId: personId,
      claimedSlug,
      requesterGithubLogin: requester.githubLogin ?? '',
      requesterGithubId,
      requesterPersonId: requester.id,
      evidence,
      status: 'open',
      submittedAt: nowIso(),
      reviewedAt: null,
      reviewedBy: null,
      reviewedReason: null,
    };
    tx.private.putClaimRequest(request);
    return { request };
  }

  /** Staff queue listing. Open requests only. */
  async staffQueue(): Promise<AccountClaimRequest[]> {
    const all = await this.#privateStore.listOpenClaimRequests();
    return all.slice().sort((a, b) => a.submittedAt.localeCompare(b.submittedAt));
  }

  /**
   * The member a request would act on, as it stands now: `claimedPersonId`
   * to a person that exists and is not deactivated. Null exactly when
   * staffApprove would refuse with `no_claimed_person`.
   */
  resolveClaimed(r: AccountClaimRequest): Person | null {
    if (!r.claimedPersonId) return null;
    const p = this.#state.people.get(r.claimedPersonId);
    return p && !p.deletedAt ? p : null;
  }

  /** The staff queue with what a reviewer needs (specs/api/account-claim.md). */
  async staffQueueView(): Promise<StaffQueueItem[]> {
    return (await this.staffQueue()).map((r) => {
      const claimed = this.resolveClaimed(r);
      const requester = r.requesterPersonId ? this.#state.people.get(r.requesterPersonId) : undefined;
      return {
        requestId: r.id,
        type: r.type,
        claimedSlug: r.claimedSlug,
        claimedPersonId: r.claimedPersonId,
        claimedPerson: claimed
          ? {
              slug: claimed.slug,
              fullName: claimed.fullName,
              createdAt: claimed.createdAt,
              imported: claimed.legacyId != null,
              githubLogin: claimed.githubUserId ? (claimed.githubLogin ?? null) : null,
              memberOfCount: membershipsOfPerson(this.#state, claimed.slug).filter((m) => m.state === 'member').length,
              isAgent: isAgentAccount(this.#state, claimed.slug),
            }
          : null,
        requesterGithubLogin: r.requesterGithubLogin,
        requesterPersonId: r.requesterPersonId,
        requesterPerson:
          requester && !requester.deletedAt
            ? { slug: requester.slug, fullName: requester.fullName, createdAt: requester.createdAt }
            : null,
        evidence: r.evidence,
        submittedAt: r.submittedAt,
      };
    });
  }

  /**
   * The pending requests reduced for an agent's alert: no evidence, no staff
   * note, no ids beyond the request's, nothing from a private profile.
   */
  async agentQueueView(): Promise<AgentClaimItem[]> {
    return (await this.staffQueue()).map((r) => {
      const claimed = this.resolveClaimed(r);
      const typed = r.claimedSlug.trim();
      return {
        requestId: r.id,
        type: r.type,
        submittedAt: r.submittedAt,
        claimedText: USERNAME_SHAPE.test(typed) ? typed : null,
        resolves: claimed !== null,
        claimedPersonSlug: claimed?.slug ?? null,
        requesterGithubLogin: r.requesterGithubLogin,
      };
    });
  }

  /** Mark a request denied. */
  async staffDeny(
    tx: DualStoreTx,
    requestId: string,
    staffPersonId: string,
    reason: string | null,
  ): Promise<
    | { ok: true; result: StaffDenyResult }
    | { ok: false; code: 'not_found' | 'already_reviewed' }
  > {
    const existing = await this.#privateStore.getClaimRequest(requestId);
    if (!existing) return { ok: false, code: 'not_found' };
    if (existing.status !== 'open') return { ok: false, code: 'already_reviewed' };

    const updated: AccountClaimRequest = {
      ...existing,
      status: 'denied',
      reviewedAt: nowIso(),
      reviewedBy: staffPersonId,
      reviewedReason: reason,
    };
    tx.private.putClaimRequest(updated);
    return { ok: true, result: { request: updated } };
  }

  /** Approve a request — pre-onboarding link or post-onboarding merge. */
  async staffApprove(
    tx: DualStoreTx,
    requestId: string,
    staffPersonId: string,
    reason: string | null,
  ): Promise<
    | { ok: true; result: StaffApproveResult }
    | {
        ok: false;
        code: 'not_found' | 'already_reviewed' | 'no_claimed_person' | 'requester_missing' | 'already_claimed' | 'agent_account';
      }
  > {
    const existing = await this.#privateStore.getClaimRequest(requestId);
    if (!existing) return { ok: false, code: 'not_found' };
    if (existing.status !== 'open') return { ok: false, code: 'already_reviewed' };
    if (!existing.claimedPersonId) return { ok: false, code: 'no_claimed_person' };

    const claimed = this.#state.people.get(existing.claimedPersonId);
    if (!claimed || claimed.deletedAt) return { ok: false, code: 'no_claimed_person' };
    // Nobody takes over an agent account, staff approval or not (specs/api/agents.md).
    if (isAgentAccount(this.#state, claimed.slug)) return { ok: false, code: 'agent_account' };

    const stateApply = new StateApply();
    const now = nowIso();

    if (existing.type === 'pre-onboarding') {
      // Link the requester's GitHub identity to the claimed legacy Person.
      // The requester has no Person yet (pre-onboarding), so on their next
      // sign-in the GitHub callback's byGithubUserId lookup will hit.
      if (claimed.githubUserId) {
        return { ok: false, code: 'already_claimed' };
      }
      const updated = PersonSchema.parse({
        ...claimed,
        githubUserId: existing.requesterGithubId,
        githubLogin: existing.requesterGithubLogin,
        githubLinkedAt: now,
        slackSamlNameId: claimed.slackSamlNameId ?? claimed.slug,
        updatedAt: now,
      });
      await tx.public.people.upsert(updated);
      stateApply.upsertPerson(updated);
      // Drop the legacy credential — the user now signs in via GitHub.
      tx.private.deleteLegacyPassword(claimed.id);

      const markedReviewed: AccountClaimRequest = {
        ...existing,
        status: 'approved',
        reviewedAt: now,
        reviewedBy: staffPersonId,
        reviewedReason: reason,
      };
      tx.private.putClaimRequest(markedReviewed);
      return { ok: true, result: { request: markedReviewed, person: updated, stateApply } };
    }

    // post-onboarding-merge
    if (!existing.requesterPersonId) return { ok: false, code: 'requester_missing' };
    const requester = this.#state.people.get(existing.requesterPersonId);
    if (!requester || requester.deletedAt) return { ok: false, code: 'requester_missing' };
    if (claimed.githubUserId) return { ok: false, code: 'already_claimed' };

    const mergeApply = await this.#mergePostOnboarding(tx, claimed, requester, now);
    // Replay all merge ops onto our StateApply via its public API.
    mergeApply.replay(stateApply);

    const markedReviewed: AccountClaimRequest = {
      ...existing,
      status: 'approved',
      reviewedAt: now,
      reviewedBy: staffPersonId,
      reviewedReason: reason,
    };
    tx.private.putClaimRequest(markedReviewed);
    return {
      ok: true,
      result: {
        request: markedReviewed,
        person: mergeApply.updatedPerson,
        stateApply,
        mergeApply,
      },
    };
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  /**
   * Link a GitHub identity to a legacy Person:
   *   - Person: set githubUserId/Login/LinkedAt, fix slackSamlNameId if absent
   *   - PrivateProfile: refresh email + emailRefreshedAt
   *   - LegacyPasswordCredential: delete (no longer needed)
   */
  async #linkLegacyPerson(
    tx: DualStoreTx,
    person: Person,
    identity: ResolvedGitHubIdentity,
    primaryEmail: string,
    currentProfile: PrivateProfile | null,
  ): Promise<AutoClaimResult> {
    const now = nowIso();
    const updated = PersonSchema.parse({
      ...person,
      githubUserId: identity.id,
      githubLogin: identity.login,
      githubLinkedAt: now,
      // Legacy import seeds slackSamlNameId from slug. If a legacy Person
      // somehow lacks it, set it to the current slug so SAML continuity holds.
      slackSamlNameId: person.slackSamlNameId ?? person.slug,
      updatedAt: now,
    });
    await tx.public.people.upsert(updated);

    const profile: PrivateProfile = PrivateProfileSchema.parse({
      personId: person.id,
      email: primaryEmail.toLowerCase(),
      emailRefreshedAt: now,
      newsletter: currentProfile?.newsletter ?? null,
      slack: currentProfile?.slack ?? null,
      slackAutoLinkOptOutAt: currentProfile?.slackAutoLinkOptOutAt ?? null,
      updatedAt: now,
    });
    tx.private.putProfile(profile);
    tx.private.deleteLegacyPassword(person.id);

    const stateApply = new StateApply().upsertPerson(updated);
    return { person: updated, stateApply };
  }

  /**
   * Merge a fresh requester Person into a legacy claimed Person. The legacy
   * Person wins (per account-migration.md): all records authored by the
   * requester are re-pointed to the legacy Person id, the requester Person is
   * hard-deleted, the legacy Person gains the GitHub link, and a slug-history
   * entry redirects the requester's slug for 90 days.
   *
   * Returns a structured payload the caller composes onto its StateApply.
   */
  async #mergePostOnboarding(
    tx: DualStoreTx,
    claimed: Person,
    requester: Person,
    now: string,
  ): Promise<MergeApply> {
    // Re-point authored records --------------------------------------------

    const reMemberships: ProjectMembership[] = [];
    const removedMemberships: ProjectMembership[] = [];
    const requesterMembershipIds = this.#state.membershipsByPerson.get(requester.slug) ?? new Set();
    for (const mId of [...requesterMembershipIds]) {
      const m = this.#state.projectMemberships.get(mId);
      if (!m) continue;
      // Both hold a record on this project: keep the one further along
      // (member over applicant over follower; admin over not) and delete the
      // other (specs/behaviors/account-migration.md).
      const theirs = membershipOf(this.#state, m.projectSlug, claimed.slug);
      if (theirs && membershipRank(theirs) >= membershipRank(m)) {
        await tx.public['project-memberships'].delete(m);
        removedMemberships.push(m);
        continue;
      }
      if (theirs) {
        await tx.public['project-memberships'].delete(theirs);
        removedMemberships.push(theirs);
      }
      const updated: ProjectMembership = ProjectMembershipSchema.parse({ ...m, personSlug: claimed.slug });
      // Path template uses {projectSlug}/{personSlug}, so re-pointing the
      // person moves the file: delete the old key, then upsert the new one.
      await tx.public['project-memberships'].delete(m);
      await tx.public['project-memberships'].upsert(updated);
      reMemberships.push(updated);
    }

    const reUpdates: ProjectUpdate[] = [];
    for (const u of this.#state.projectUpdates.values()) {
      if (u.authorId !== requester.id) continue;
      const updated: ProjectUpdate = { ...u, authorId: claimed.id };
      await tx.public['project-updates'].upsert(updated);
      reUpdates.push(updated);
    }

    const reBuzz: ProjectBuzz[] = [];
    for (const b of this.#state.projectBuzz.values()) {
      if (b.postedById !== requester.id) continue;
      const updated: ProjectBuzz = { ...b, postedById: claimed.id };
      await tx.public['project-buzz'].upsert(updated);
      reBuzz.push(updated);
    }

    const reRoles: HelpWantedRole[] = [];
    for (const r of this.#state.helpWantedRoles.values()) {
      let updated: HelpWantedRole | null = null;
      if (r.postedById === requester.id) {
        updated = { ...(updated ?? r), postedById: claimed.id };
      }
      if (r.filledByIds.includes(requester.id)) {
        const ids = r.filledByIds.map((id) => (id === requester.id ? claimed.id : id));
        updated = { ...(updated ?? r), filledByIds: [...new Set(ids)] };
      }
      if (updated) {
        await tx.public['help-wanted-roles'].upsert(updated);
        reRoles.push(updated);
      }
    }

    // RSVPs reference the person by slug too: re-point them, dropping any for
    // an event the claimed Person is already going to.
    const reRsvps: EventRsvp[] = [];
    const removedRsvps: EventRsvp[] = [];
    for (const rsvpId of this.#state.rsvpsByPerson.get(requester.slug) ?? new Set<string>()) {
      const r = this.#state.eventRsvps.get(rsvpId);
      if (!r) continue;
      await tx.public['event-rsvps'].delete(r);
      if (this.#state.rsvpIdByEventAndPerson.has(rsvpKey(r.eventSlug, claimed.slug))) {
        removedRsvps.push(r);
        continue;
      }
      const updated = EventRsvpSchema.parse({ ...r, personSlug: claimed.slug });
      await tx.public['event-rsvps'].upsert(updated);
      reRsvps.push(updated);
    }

    // Update the claimed Person with GitHub identity ----------------------

    const updatedClaimed = PersonSchema.parse({
      ...claimed,
      githubUserId: requester.githubUserId ?? claimed.githubUserId ?? null,
      githubLogin: requester.githubLogin ?? claimed.githubLogin ?? null,
      githubLinkedAt: now,
      slackSamlNameId: claimed.slackSamlNameId ?? claimed.slug,
      updatedAt: now,
    });
    await tx.public.people.upsert(updatedClaimed);

    // Slug history for requester's old slug -------------------------------

    const slugHistory: SlugHistory = SlugHistorySchema.parse({
      id: uuidv7(),
      entityType: 'person',
      oldSlug: requester.slug,
      newSlug: claimed.slug,
      entityId: claimed.id,
      changedAt: now,
      expiresAt: expiresInDays(SLUG_HISTORY_TTL_DAYS),
    });
    await tx.public['slug-history'].upsert(slugHistory);

    // Hard-delete the requester Person -----------------------------------
    // (the slugHistory record is replayed into the in-memory state via
    // MergeApply below — same lockstep guarantee the other state-apply
    // ops get.)

    await tx.public.people.delete(requester);

    // Private side: refresh claimed profile email if requester had a fresher
    // one, then delete requester's profile.
    const claimedProfile = await this.#privateStore.getProfile(claimed.id);
    const requesterProfile = await this.#privateStore.getProfile(requester.id);
    if (requesterProfile) {
      const merged: PrivateProfile = PrivateProfileSchema.parse({
        personId: claimed.id,
        email: requesterProfile.email,
        emailRefreshedAt: now,
        newsletter: claimedProfile?.newsletter ?? requesterProfile.newsletter ?? null,
        // Same human: a Slack link made from either account survives the merge.
        slack: requesterProfile.slack ?? claimedProfile?.slack ?? null,
        slackAutoLinkOptOutAt: requesterProfile.slackAutoLinkOptOutAt ?? claimedProfile?.slackAutoLinkOptOutAt ?? null,
        updatedAt: now,
      });
      tx.private.putProfile(merged);
      tx.private.deleteProfile(requester.id);
    }
    // No legacy password remains for the claimed Person at this point
    // (post-onboarding flow means the legacy Person was unclaimed); delete
    // anything still present defensively.
    tx.private.deleteLegacyPassword(claimed.id);

    return new MergeApply({
      updatedPerson: updatedClaimed,
      deletedRequesterPersonId: requester.id,
      deletedRequesterSlug: requester.slug,
      slugHistory,
      reMemberships,
      removedMemberships,
      reUpdates,
      reBuzz,
      reRoles,
      reRsvps,
      removedRsvps,
    });
  }
}

// ---------------------------------------------------------------------------
// MergeApply — sequenced in-memory updates queued for the post-onboarding merge
// ---------------------------------------------------------------------------

interface MergeApplyInput {
  readonly updatedPerson: Person;
  readonly deletedRequesterPersonId: string;
  readonly deletedRequesterSlug: string;
  readonly slugHistory: SlugHistory;
  readonly reMemberships: ProjectMembership[];
  readonly removedMemberships: ProjectMembership[];
  readonly reUpdates: ProjectUpdate[];
  readonly reBuzz: ProjectBuzz[];
  readonly reRoles: HelpWantedRole[];
  readonly reRsvps: EventRsvp[];
  readonly removedRsvps: EventRsvp[];
}

export class MergeApply {
  readonly updatedPerson: Person;
  readonly deletedRequesterPersonId: string;
  readonly ops: ReadonlyArray<unknown> = [];
  readonly #input: MergeApplyInput;

  constructor(input: MergeApplyInput) {
    this.#input = input;
    this.updatedPerson = input.updatedPerson;
    this.deletedRequesterPersonId = input.deletedRequesterPersonId;
  }

  /**
   * Replay all merge mutations onto a StateApply via its public API. After
   * `stateApply.apply()`, callers must also invoke `hardRemovePersonFromState`
   * to clear the requester Person — StateApply doesn't expose a hard-remove
   * for Person, and the merge specifically wants the requester id to disappear.
   */
  replay(stateApply: StateApply): void {
    const i = this.#input;
    stateApply.upsertPerson(i.updatedPerson);
    stateApply.upsertSlugHistory(i.slugHistory);
    // Re-pointed records keep their ids, so upserting them replaces the old
    // index entries (index* unindexes the previous version of an id).
    // Removals first: a dropped record and the re-pointed one share a
    // (project, person) pair, and the admin index is keyed by that pair.
    for (const m of i.removedMemberships) stateApply.removeMembership(m);
    for (const m of i.reMemberships) stateApply.upsertMembership(m);
    for (const u of i.reUpdates) stateApply.upsertProjectUpdate(u);
    for (const b of i.reBuzz) stateApply.upsertProjectBuzz(b);
    for (const r of i.reRoles) stateApply.upsertHelpWantedRole(r);
    for (const r of i.reRsvps) stateApply.upsertEventRsvp(r);
    for (const r of i.removedRsvps) stateApply.removeEventRsvp(r);
  }

  hardRemovePersonFromState(state: InMemoryState, fts: { removePerson: (slug: string) => void }): void {
    const i = this.#input;
    const oldId = i.deletedRequesterPersonId;
    const oldSlug = i.deletedRequesterSlug;
    state.people.delete(oldId);
    state.personSlugById.delete(oldId);
    state.personIdBySlug.delete(oldSlug);
    fts.removePerson(oldSlug);
  }
}

