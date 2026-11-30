/**
 * Application email and the application sweep —
 * specs/behaviors/project-membership.md → Notifications, and
 * specs/api/projects-applications.md → Notes (Sweeps).
 *
 * Every recipient address is read from the private store at send time and
 * written nowhere. An admin with no deliverable address is skipped, never
 * replaced by someone else (the old help-wanted interest email passed no
 * recipient at all; this resolver is its fix).
 *
 * The sweep: notify admins when a held application becomes visible, send
 * the 14-day reminder once, and close applications 30 days past visibleAt
 * (`closedBy = site`). It records `notifiedAt` / `remindedAt` in its own
 * commit before sending, and closes in one commit per run, both as
 * `cfp-api`. Sends are at most once; a failed send is logged, not retried.
 */
import type { FastifyBaseLogger } from 'fastify';
import type { Person, ProjectMembership } from '@cfp/shared/schemas';

import type { Notifier } from '../notify/index.js';
import type { FtsEngine } from '../store/fts.js';
import { personBySlug, projectBySlug, type InMemoryState } from '../store/memory/state.js';
import type { PrivateStore } from '../store/private/interface.js';
import { StateApply } from '../store/state-apply.js';
import type { Store } from '../store/store.js';
import { adminPeople, hasDeliverableEmail } from './memberships.js';
import { applicantFacts, type ProjectApplicationService } from './project-application.js';

const DAY = 24 * 60 * 60 * 1000;
export const REMINDER_AFTER_MS = 14 * DAY;
export const CLOSE_AFTER_MS = 30 * DAY;
/** The sweep runs shortly after boot and then hourly (at least daily, as the spec asks). */
export const APPLICATION_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

const SITE_AUTHOR = { name: 'cfp-api', email: 'api@codeforphilly.org' };

/** Each active admin of a project with a deliverable address. */
export async function activeAdminRecipients(
  state: InMemoryState,
  privateStore: PrivateStore,
  projectSlug: string,
): Promise<Array<{ person: Person; email: string }>> {
  const out: Array<{ person: Person; email: string }> = [];
  for (const person of adminPeople(state, projectSlug)) {
    if (person.deletedAt) continue;
    const profile = await privateStore.getProfile(person.id);
    if (profile && hasDeliverableEmail(profile)) out.push({ person, email: profile.email });
  }
  return out;
}

export interface ApplicationNoticeDeps {
  readonly state: InMemoryState;
  readonly privateStore: PrivateStore;
  readonly notifier: Notifier;
  readonly log: FastifyBaseLogger;
}

export class ApplicationNotices {
  readonly #d: ApplicationNoticeDeps;

  constructor(deps: ApplicationNoticeDeps) {
    this.#d = deps;
  }

  /** Tell every active admin about a visible application (or remind them of it). Returns emails attempted. */
  async toAdmins(m: ProjectMembership, reminder: boolean): Promise<number> {
    const { state } = this.#d;
    const project = projectBySlug(state, m.projectSlug);
    const applicant = personBySlug(state, m.personSlug);
    const app = m.application;
    if (!project || !applicant || applicant.deletedAt || !app) return 0;
    const needs = app.roleIds.map((id) => state.helpWantedRoles.get(id)?.title).filter((t): t is string => !!t);
    const facts = applicantFacts(state, applicant, project.slug);
    let attempted = 0;
    for (const { person, email } of await activeAdminRecipients(state, this.#d.privateStore, project.slug)) {
      attempted += 1;
      try {
        await this.#d.notifier.notifyNewApplication({
          email,
          fullName: person.fullName,
          projectTitle: project.title,
          projectSlug: project.slug,
          applicantName: applicant.fullName,
          applicantSlug: applicant.slug,
          facts,
          needs,
          offer: app.offer ?? null,
          reminder,
        });
      } catch (err) {
        this.#d.log.error({ err, project: project.slug }, 'application notice: send threw');
      }
    }
    if (attempted === 0) this.#d.log.info({ project: project.slug }, 'application notice: no admin with a deliverable address');
    return attempted;
  }

  /**
   * Tell the admin an agent named that it recorded a decision in their name
   * (authorization.md → On behalf of a project admin). Skipped, never
   * redirected, when they have no deliverable address.
   */
  async confirmAgentDecision(
    admin: Person,
    project: { slug: string; title: string },
    applicant: Person,
    decision: 'accepted' | 'closed',
    agent: Person,
  ): Promise<boolean> {
    const profile = await this.#d.privateStore.getProfile(admin.id);
    if (!profile || !hasDeliverableEmail(profile)) {
      this.#d.log.info({ project: project.slug, decision }, 'agent decision confirmation: no deliverable address; skipped');
      return false;
    }
    try {
      await this.#d.notifier.notifyAgentDecisionConfirmation({
        email: profile.email,
        fullName: admin.fullName,
        projectTitle: project.title,
        projectSlug: project.slug,
        applicantName: applicant.fullName,
        decision,
        agentName: agent.fullName,
      });
      return true;
    } catch (err) {
      this.#d.log.error({ err, project: project.slug, decision }, 'agent decision confirmation: send threw');
      return false;
    }
  }

  /** Tell the applicant the outcome. The note goes only into this email. */
  async toApplicant(
    m: ProjectMembership,
    outcome: 'accepted' | 'closed' | 'closed-for-age',
    note: string | null = null,
  ): Promise<boolean> {
    const { state } = this.#d;
    const project = projectBySlug(state, m.projectSlug);
    const applicant = personBySlug(state, m.personSlug);
    if (!project || !applicant || applicant.deletedAt) return false;
    const profile = await this.#d.privateStore.getProfile(applicant.id);
    if (!profile || !hasDeliverableEmail(profile)) {
      this.#d.log.info({ project: project.slug, outcome }, 'application decision: no deliverable address; skipped');
      return false;
    }
    try {
      await this.#d.notifier.notifyApplicationDecision({
        email: profile.email,
        fullName: applicant.fullName,
        projectTitle: project.title,
        projectSlug: project.slug,
        outcome,
        note,
        chatChannel: project.chatChannel ?? null,
      });
      return true;
    } catch (err) {
      this.#d.log.error({ err, project: project.slug, outcome }, 'application decision: send threw');
      return false;
    }
  }
}

export interface ApplicationSweepDeps extends ApplicationNoticeDeps {
  readonly store: Store;
  readonly fts: FtsEngine;
  readonly applications: ProjectApplicationService;
}

export interface SweepResult {
  readonly notified: number;
  readonly reminded: number;
  readonly closed: number;
}

export class ApplicationSweepService {
  readonly #d: ApplicationSweepDeps;
  readonly #notices: ApplicationNotices;

  constructor(deps: ApplicationSweepDeps) {
    this.#d = deps;
    this.#notices = new ApplicationNotices(deps);
  }

  async sweep(now: Date = new Date()): Promise<SweepResult> {
    const { state } = this.#d;
    const t = now.getTime();
    const open = [...state.projectMemberships.values()].filter(
      (m) => m.state === 'applicant' && m.application?.status === 'open',
    );

    // 1. Close for age: 30 days past visibleAt, hidden or not (the clock runs while hidden).
    const toClose = open.filter((m) => t >= Date.parse(m.application!.visibleAt) + CLOSE_AFTER_MS);
    if (toClose.length > 0) {
      const closed = toClose.map((m) => this.#d.applications.closedForAge(m, now));
      await this.#d.store.transact(
        {
          message:
            `applications: close ${closed.length} for age\n\n` +
            'Open 30 days after admins could see them, with no decision:\n' +
            closed.map((m) => `- ${m.projectSlug}/${m.personSlug}`).join('\n') +
            '\n',
          author: SITE_AUTHOR,
          trailers: { Action: 'project-membership.close', 'Closed-By': 'site' },
        },
        async (tx) => {
          for (const m of closed) await tx.public['project-memberships'].upsert(m);
        },
      );
      const apply = new StateApply();
      for (const m of closed) apply.upsertMembership(m);
      apply.apply(state, this.#d.fts);
      for (const m of closed) await this.#notices.toApplicant(m, 'closed-for-age');
    }

    // 2. Notices due on the rest, skipping hidden (deactivated) applicants.
    const closedIds = new Set(toClose.map((m) => m.id));
    const due: Array<{ m: ProjectMembership; reminder: boolean }> = [];
    for (const m of open) {
      if (closedIds.has(m.id)) continue;
      const person = personBySlug(state, m.personSlug);
      if (!person || person.deletedAt) continue;
      const app = m.application!;
      const visibleAt = Date.parse(app.visibleAt);
      if (visibleAt > t) continue;
      if (!app.notifiedAt) due.push({ m, reminder: false });
      else if (!app.remindedAt && t >= visibleAt + REMINDER_AFTER_MS) due.push({ m, reminder: true });
    }
    if (due.length > 0) {
      // Taken now, not at the start of the run: the closes and their emails
      // above may have taken a while, and the agent feed orders events by
      // these stamps (agent-applications.md → GET /api/agent/events).
      const at = new Date(Math.max(now.getTime(), Date.now())).toISOString();
      const marked = due.map(({ m, reminder }) => ({
        reminder,
        m: { ...m, application: { ...m.application!, ...(reminder ? { remindedAt: at } : { notifiedAt: at }) } },
      }));
      await this.#d.store.transact(
        {
          message:
            `applications: record ${marked.length} admin notice(s)\n\n` +
            marked.map(({ m, reminder }) => `- ${m.projectSlug}/${m.personSlug}: ${reminder ? 'reminder' : 'new'}`).join('\n') +
            '\n',
          author: SITE_AUTHOR,
        },
        async (tx) => {
          for (const { m } of marked) await tx.public['project-memberships'].upsert(m);
        },
      );
      const apply = new StateApply();
      for (const { m } of marked) apply.upsertMembership(m);
      apply.apply(state, this.#d.fts);
      for (const { m, reminder } of marked) await this.#notices.toAdmins(m, reminder);
    }

    return {
      notified: due.filter((d) => !d.reminder).length,
      reminded: due.filter((d) => d.reminder).length,
      closed: toClose.length,
    };
  }
}
