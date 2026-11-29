/**
 * Follower email — specs/behaviors/project-membership.md → Notifications.
 *
 * A new project update or a new open need goes to every follower, applicant
 * and member of the project except the poster, skipping muted records and
 * deactivated people, at most 3 posts per project in any 24 hours. Posts past
 * the cap send nothing (they are on the page). The cap is an in-process
 * counter: a restart resets it, as it does the rate limits.
 *
 * Fire-and-forget: callers do not await delivery, and a failure never fails
 * the post. Addresses are read from private profiles at send time.
 */
import type { FastifyBaseLogger } from 'fastify';

import type { Notifier } from '../notify/index.js';
import { personBySlug, type InMemoryState } from '../store/memory/state.js';
import type { PrivateStore } from '../store/private/interface.js';
import { hasDeliverableEmail, membershipsOfProject } from './memberships.js';
import { renderMarkdown, truncate } from './serializers/common.js';

export const FOLLOWER_EMAIL_CAP = 3;
export const FOLLOWER_EMAIL_WINDOW_MS = 24 * 60 * 60 * 1000;
const EXCERPT_CHARS = 500;

export type FollowerPost =
  | { readonly kind: 'update'; readonly number: number; readonly body: string; readonly authorName: string }
  | { readonly kind: 'need'; readonly roleId: string; readonly title: string; readonly description: string };

export interface FollowerMailerDeps {
  readonly state: InMemoryState;
  readonly privateStore: PrivateStore;
  readonly notifier: Notifier;
  readonly log: FastifyBaseLogger;
}

export class FollowerMailer {
  readonly #d: FollowerMailerDeps;
  /** projectSlug → send times (ms) inside the window. */
  readonly #sends = new Map<string, number[]>();

  constructor(deps: FollowerMailerDeps) {
    this.#d = deps;
  }

  /**
   * Take one slot in the project's cap. False when three posts have already
   * gone out in the last 24 hours.
   */
  #takeSlot(projectSlug: string, now: number): boolean {
    const recent = (this.#sends.get(projectSlug) ?? []).filter((t) => now - t < FOLLOWER_EMAIL_WINDOW_MS);
    if (recent.length >= FOLLOWER_EMAIL_CAP) {
      this.#sends.set(projectSlug, recent);
      return false;
    }
    recent.push(now);
    this.#sends.set(projectSlug, recent);
    return true;
  }

  /** Who hears about a post on the project: everyone with a record but the poster, unmuted and active. */
  recipients(projectSlug: string, posterId: string | null): Array<{ personId: string; fullName: string }> {
    const out: Array<{ personId: string; fullName: string }> = [];
    for (const m of membershipsOfProject(this.#d.state, projectSlug)) {
      if (m.muted === true) continue;
      const person = personBySlug(this.#d.state, m.personSlug);
      if (!person || person.deletedAt || person.id === posterId) continue;
      out.push({ personId: person.id, fullName: person.fullName });
    }
    return out;
  }

  /**
   * Email the project's followers about a post. Resolves with how many emails
   * were attempted; `capped` when the post was past the cap and nothing went.
   */
  async notify(
    projectSlug: string,
    posterId: string | null,
    post: FollowerPost,
    now: Date = new Date(),
  ): Promise<{ attempted: number; capped: boolean }> {
    const project = this.#d.state.projects.get(this.#d.state.projectIdBySlug.get(projectSlug) ?? '');
    if (!project || project.deletedAt) return { attempted: 0, capped: false };
    const recipients = this.recipients(projectSlug, posterId);
    if (recipients.length === 0) return { attempted: 0, capped: false };
    if (!this.#takeSlot(projectSlug, now.getTime())) {
      this.#d.log.info({ project: projectSlug, kind: post.kind }, 'follower email: over the 3-per-24h cap; skipped');
      return { attempted: 0, capped: true };
    }

    let attempted = 0;
    for (const r of recipients) {
      const profile = await this.#d.privateStore.getProfile(r.personId);
      if (!profile || !hasDeliverableEmail(profile)) {
        this.#d.log.info({ project: projectSlug, kind: post.kind }, 'follower email: no deliverable address; skipped');
        continue;
      }
      attempted += 1;
      const base = { email: profile.email, fullName: r.fullName, projectTitle: project.title, projectSlug };
      try {
        if (post.kind === 'update') {
          await this.#d.notifier.notifyProjectUpdate({
            ...base,
            number: post.number,
            authorName: post.authorName,
            excerpt: truncate(renderMarkdown(post.body).excerpt, EXCERPT_CHARS),
          });
        } else {
          await this.#d.notifier.notifyNewNeed({
            ...base,
            roleId: post.roleId,
            title: post.title,
            excerpt: truncate(renderMarkdown(post.description).excerpt, EXCERPT_CHARS),
          });
        }
      } catch (err) {
        this.#d.log.error({ err, project: projectSlug, kind: post.kind }, 'follower email: send threw');
      }
    }
    return { attempted, capped: false };
  }
}
