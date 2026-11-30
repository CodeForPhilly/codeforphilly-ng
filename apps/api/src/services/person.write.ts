/**
 * Person writes:
 *  - PATCH  /api/people/:slug              (self | staff)
 *  - POST   /api/people/:slug/deactivate   (self | staff)
 *  - POST   /api/people/:slug/reactivate   (self | staff)
 *  - POST   /api/people/:slug/purge        (administrator)
 *  - PATCH  /api/people/:slug/newsletter   (self | staff) — private-store only
 *
 * Avatar upload is handled by a separate multipart route handler that
 * stages an attachment then calls a Person update; it is not covered by
 * this service in v1.
 */
import { randomBytes } from 'node:crypto';
import { uuidv7 } from 'uuidv7';
import {
  PersonSchema,
  PrivateProfileSchema,
  humanEvaluatorFor,
  type Person,
  type PrivateProfile,
  type SpamPurge,
} from '@cfp/shared/schemas';
import type { DualStoreTx } from '../store/store.js';
import type { InMemoryState } from '../store/memory/state.js';
import { StateApply } from '../store/state-apply.js';
import {
  ApiNotFoundError,
  ApiValidationError,
  ConflictError,
} from '../lib/errors.js';
import {
  isReservedSlug,
  isValidPersonSlug,
} from '../lib/slug.js';
import { requireAuth } from '../auth/require.js';
import { isAgentAccount } from '../auth/agent-grant.js';
import type { SessionContext } from '../auth/middleware.js';
import { applyTagsForEntity, type TagAssignmentInput, type TagNamespace } from './tag.write.js';
import type { PrivateStore } from '../store/private/index.js';
import { cascadeRename } from './reference-cascade.js';
import { purgePeople } from './person-purge.js';
import { spamPurgeRecord } from './spam-purges.js';
import { purgeableProjects } from './project-purge.js';
import { rekeyAttachment, upsertMoved } from './slug-rename.js';
import { slugHasModerationHistory } from './votes.js';

function nowIso(): string {
  return new Date().toISOString();
}

function unsubscribeToken(): string {
  return randomBytes(32).toString('base64url');
}

export interface UpdatePersonInput {
  readonly fullName?: string;
  readonly firstName?: string | null;
  readonly lastName?: string | null;
  readonly bio?: string | null;
  readonly slug?: string;
  readonly email?: string;
  readonly slackHandle?: string | null;
  readonly tags?: {
    readonly topic?: string[];
    readonly tech?: string[];
  };
}

export class PersonWriteService {
  readonly #state: InMemoryState;
  readonly #privateStore: PrivateStore;

  constructor(state: InMemoryState, privateStore: PrivateStore) {
    this.#state = state;
    this.#privateStore = privateStore;
  }

  async update(
    tx: DualStoreTx,
    slug: string,
    input: UpdatePersonInput,
    session: SessionContext,
  ): Promise<{ person: Person; stateApply: StateApply }> {
    const existing = this.#personOrThrow(slug);
    requireAuth('self | staff', { session, selfId: existing.id });

    let newSlug = existing.slug;
    if (input.slug !== undefined && input.slug !== existing.slug) {
      // An agent's votes and purges are recorded under `agent-<slug>`, which a
      // rename would not follow (specs/api/agents.md → The agent account).
      if (isAgentAccount(this.#state, existing.slug)) {
        throw new ConflictError('An agent account cannot be renamed', 'agent_account');
      }
      const candidate = input.slug.toLowerCase();
      if (!isValidPersonSlug(candidate)) {
        throw new ApiValidationError('Invalid slug format', { slug: 'invalid format' });
      }
      if (isReservedSlug(candidate)) {
        throw new ApiValidationError('Slug is reserved', { slug: 'slug_reserved' });
      }
      if (this.#state.personIdBySlug.has(candidate)) {
        throw new ConflictError(`Slug '${candidate}' is already taken`, 'slug_taken');
      }
      // specs/behaviors/slug-handles.md → Moderation history retires a slug.
      if (slugHasModerationHistory(this.#state, candidate)) {
        throw new ApiValidationError(
          `Slug '${candidate}' belonged to an earlier account with moderation history; choose another`,
          { slug: 'slug_retired' },
        );
      }
      newSlug = candidate;
    }

    // Email uniqueness (private store)
    if (input.email !== undefined) {
      const normalized = input.email.toLowerCase();
      const ownerId = await this.#privateStore.findPersonIdByEmail(normalized);
      if (ownerId && ownerId !== existing.id) {
        throw new ConflictError(`Email is already in use`, 'email_taken');
      }
    }

    const now = nowIso();
    const updated: Person = PersonSchema.parse({
      ...existing,
      fullName: input.fullName ?? existing.fullName,
      firstName: input.firstName === undefined ? (existing.firstName ?? null) : input.firstName,
      lastName: input.lastName === undefined ? (existing.lastName ?? null) : input.lastName,
      bio: input.bio === undefined ? (existing.bio ?? null) : input.bio,
      slackHandle:
        input.slackHandle === undefined ? (existing.slackHandle ?? null) : input.slackHandle,
      slug: newSlug,
      avatarKey: rekeyAttachment(existing.avatarKey, 'people', existing.slug, newSlug),
      updatedAt: now,
    });

    const stateApply = new StateApply();

    if (newSlug !== existing.slug) {
      const history = {
        id: uuidv7(),
        entityType: 'person' as const,
        oldSlug: existing.slug,
        newSlug,
        entityId: existing.id,
        changedAt: now,
        expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString(),
      };
      await tx.public['slug-history'].upsert(history);
      stateApply.renamePersonSlug(existing.id, existing.slug, newSlug);
      stateApply.upsertSlugHistory(history);
    }

    // Moves the record and its attachments when the slug changed.
    await upsertMoved(tx.public.people, existing, updated);
    stateApply.upsertPerson(updated);

    if (newSlug !== existing.slug) {
      // Memberships, RSVPs and evaluations reference the person by
      // slug and live under it: move them in this same commit.
      await cascadeRename(tx, this.#state, stateApply, {
        target: 'people',
        oldSlug: existing.slug,
        newSlug,
      });
    }

    // Email change → private profile update (no public diff)
    if (input.email !== undefined) {
      const existingProfile = await this.#privateStore.getProfile(existing.id);
      const profile: PrivateProfile = PrivateProfileSchema.parse({
        personId: existing.id,
        email: input.email.toLowerCase(),
        emailRefreshedAt: now,
        newsletter: existingProfile?.newsletter ?? null,
        slack: existingProfile?.slack ?? null,
        slackAutoLinkOptOutAt: existingProfile?.slackAutoLinkOptOutAt ?? null,
        updatedAt: now,
      });
      tx.private.putProfile(profile);
    }

    if (input.tags) {
      const existingTas = [...(this.#state.tagAssignmentsByTaggable.get(existing.id) ?? [])]
        .map((taId) => this.#state.tagAssignments.get(taId))
        .filter((ta): ta is NonNullable<typeof ta> => ta?.taggableType === 'person');
      await applyTagsForEntity(tx, {
        taggableType: 'person',
        taggableId: existing.id,
        assignedById: session.person?.id ?? null,
        state: this.#state,
        requested: this.#buildTagInputs(input.tags),
        existing: existingTas,
        replaceNamespaces: Object.keys(input.tags) as Array<TagNamespace>,
        session,
        stateApply,
      });
    }

    return { person: updated, stateApply };
  }

  /**
   * Deactivate — self-service or staff.
   * Sets `deletedAt = now()`. The person can still sign in and reactivate.
   * Spec: specs/behaviors/person-lifecycle.md
   */
  async deactivate(
    tx: DualStoreTx,
    slug: string,
    session: SessionContext,
  ): Promise<{ person: Person; stateApply: StateApply }> {
    // Look up by slug even if already deleted — self-service path may need it.
    // #personOrThrow filters out deleted; use the raw map here.
    const id = this.#state.personIdBySlug.get(slug);
    if (!id) throw new ApiNotFoundError(`Person '${slug}' not found`);
    const existing = this.#state.people.get(id);
    if (!existing) throw new ApiNotFoundError(`Person '${slug}' not found`);

    requireAuth('self | staff', { session, selfId: existing.id });

    if (existing.deletedAt) {
      // Already deactivated — idempotent, return current state.
      return { person: existing, stateApply: new StateApply() };
    }

    const now = nowIso();
    const updated: Person = PersonSchema.parse({
      ...existing,
      deletedAt: now,
      updatedAt: now,
    });

    await tx.public.people.upsert(updated);
    const stateApply = new StateApply().upsertPerson(updated);
    return { person: updated, stateApply };
  }

  /**
   * Reactivate — self-service or staff. Clears `deletedAt`.
   * Note: the route must look up the person even when deactivated so the
   * self-service reactivation path works. Non-staff callers may reactivate
   * ONLY their own account (enforced by `requireAuth('self | staff', ...)`).
   * Spec: specs/behaviors/person-lifecycle.md
   */
  async reactivate(
    tx: DualStoreTx,
    slug: string,
    session: SessionContext,
  ): Promise<{ person: Person; stateApply: StateApply }> {
    // Must look up even if deleted (deactivated users can self-reactivate).
    const id = this.#state.personIdBySlug.get(slug);
    if (!id) throw new ApiNotFoundError(`Person '${slug}' not found`);
    const existing = this.#state.people.get(id);
    if (!existing) throw new ApiNotFoundError(`Person '${slug}' not found`);

    requireAuth('self | staff', { session, selfId: existing.id });

    if (!existing.deletedAt) {
      // Already active — idempotent.
      return { person: existing, stateApply: new StateApply() };
    }

    const now = nowIso();
    const updated: Person = PersonSchema.parse({
      ...existing,
      deletedAt: null,
      updatedAt: now,
    });

    await tx.public.people.upsert(updated);
    const stateApply = new StateApply().upsertPerson(updated);
    return { person: updated, stateApply };
  }

  /**
   * Purge — admin-only cascading hard delete.
   *
   * One transaction that hard-deletes:
   *   - the person record
   *   - all project-memberships for the person
   *   - all tag-assignments where taggableType = 'person' + taggableId = personId
   *   - all project-updates authored by the person (DELETE, not null)
   *   - all project-buzz posted by the person (DELETE, not null)
   *   - all blog-posts authored by the person (DELETE, not null)
   *
   * Unlike the offline spam-prune (which nulls authorId on updates), purge
   * DELETES authored content — it is the on-demand garbage-collection path.
   * Spec: specs/behaviors/person-lifecycle.md
   */
  async purge(
    tx: DualStoreTx,
    slug: string,
    session: SessionContext,
    opts: {
      /** "This was spam": write a spam-purges record that blocks re-sign-up (specs/api/people.md). */
      readonly spam?: { readonly reason: string | null; readonly beforeCommit: () => Promise<string> };
    } = {},
  ): Promise<{ stateApply: StateApply; spamPurge: SpamPurge | null }> {
    requireAuth('administrator', { session });

    const id = this.#state.personIdBySlug.get(slug);
    if (!id) throw new ApiNotFoundError(`Person '${slug}' not found`);
    const existing = this.#state.people.get(id);
    if (!existing) throw new ApiNotFoundError(`Person '${slug}' not found`);

    const stateApply = new StateApply();
    await purgePeople(tx, this.#state, stateApply, [existing]);

    let spamPurge: SpamPurge | null = null;
    if (opts.spam) {
      spamPurge = spamPurgeRecord({
        person: existing,
        by: humanEvaluatorFor(session.person!.slug),
        reason: opts.spam.reason,
        beforeCommit: await opts.spam.beforeCommit(),
      });
      await tx.public['spam-purges'].upsert(spamPurge);
      stateApply.upsertSpamPurge(spamPurge);
    }

    return { stateApply, spamPurge };
  }

  /**
   * The projects a purge of this person would delete with them —
   * specs/api/people.md → GET /api/people/:slug/purge-preview.
   */
  purgePreview(slug: string, session: SessionContext): { projects: Array<{ slug: string; title: string }> } {
    requireAuth('administrator', { session });
    // Deactivated people included: a spam vote deactivates, and they're who gets purged.
    const id = this.#state.personIdBySlug.get(slug);
    const person = id ? this.#state.people.get(id) : undefined;
    if (!person) throw new ApiNotFoundError(`Person '${slug}' not found`);
    return {
      projects: purgeableProjects(this.#state, [person]).map((p) => ({ slug: p.slug, title: p.title })),
    };
  }

  /**
   * Set a person's accountLevel — administrator only. This is the sole path
   * for changing accountLevel (never via the generic PATCH), so the privilege
   * change is explicit and audit-logged. Rejects demoting the last
   * administrator with a 422 to avoid locking everyone out.
   * Spec: specs/api/people.md → POST /api/people/:slug/account-level
   */
  async setAccountLevel(
    tx: DualStoreTx,
    slug: string,
    level: Person['accountLevel'],
    session: SessionContext,
  ): Promise<{ person: Person; previousLevel: Person['accountLevel']; stateApply: StateApply }> {
    requireAuth('administrator', { session });

    const id = this.#state.personIdBySlug.get(slug);
    if (!id) throw new ApiNotFoundError(`Person '${slug}' not found`);
    const existing = this.#state.people.get(id);
    if (!existing) throw new ApiNotFoundError(`Person '${slug}' not found`);

    const previousLevel = existing.accountLevel;

    // An agent account is never staff, so an agent's vote and a human's vote
    // can never come from one account (specs/api/agents.md).
    if (level !== 'user' && isAgentAccount(this.#state, existing.slug)) {
      throw new ConflictError('An agent account cannot be raised above user', 'agent_account');
    }

    // Idempotent: setting the current level is a no-op (no commit).
    if (previousLevel === level) {
      return { person: existing, previousLevel, stateApply: new StateApply() };
    }

    // Last-administrator guard: never let the count of administrators reach
    // zero, or admin operations become unreachable for everyone (this covers
    // an admin demoting themselves while sole administrator).
    if (previousLevel === 'administrator' && level !== 'administrator') {
      let adminCount = 0;
      for (const p of this.#state.people.values()) {
        if (p.accountLevel === 'administrator') adminCount += 1;
      }
      if (adminCount <= 1) {
        throw new ApiValidationError(
          'Cannot demote the last administrator — at least one administrator must remain.',
          { level: 'last_administrator' },
        );
      }
    }

    const updated: Person = PersonSchema.parse({
      ...existing,
      accountLevel: level,
      updatedAt: nowIso(),
    });

    await tx.public.people.upsert(updated);
    const stateApply = new StateApply().upsertPerson(updated);
    return { person: updated, previousLevel, stateApply };
  }

  async updateNewsletter(
    slug: string,
    optedIn: boolean,
    session: SessionContext,
  ): Promise<{ profile: PrivateProfile }> {
    const existing = this.#personOrThrow(slug);
    requireAuth('self | staff', { session, selfId: existing.id });

    const current = await this.#privateStore.getProfile(existing.id);
    if (!current) {
      throw new ApiNotFoundError(`No private profile for '${slug}'`);
    }

    const now = nowIso();
    const newsletter = current.newsletter ?? null;

    const updatedNewsletter = optedIn
      ? {
          optedIn: true,
          optedInAt: now,
          optedOutAt: newsletter?.optedOutAt ?? null,
          unsubscribeToken: newsletter?.unsubscribeToken ?? unsubscribeToken(),
        }
      : {
          optedIn: false,
          optedInAt: newsletter?.optedInAt ?? null,
          optedOutAt: now,
          unsubscribeToken: newsletter?.unsubscribeToken ?? null,
        };

    const profile: PrivateProfile = PrivateProfileSchema.parse({
      ...current,
      newsletter: updatedNewsletter,
      updatedAt: now,
    });

    // Private-only mutation — no public commit
    await this.#privateStore.putProfile(profile);
    return { profile };
  }

  #personOrThrow(slug: string): Person {
    const id = this.#state.personIdBySlug.get(slug);
    if (!id) throw new ApiNotFoundError(`Person '${slug}' not found`);
    const p = this.#state.people.get(id);
    if (!p || p.deletedAt) throw new ApiNotFoundError(`Person '${slug}' not found`);
    return p;
  }

  #buildTagInputs(
    tags: NonNullable<UpdatePersonInput['tags']>,
  ): TagAssignmentInput[] {
    const out: TagAssignmentInput[] = [];
    for (const ns of ['topic', 'tech'] as const) {
      const slugs = tags[ns] ?? [];
      for (const s of slugs) out.push({ namespace: ns, slug: s });
    }
    return out;
  }
}

