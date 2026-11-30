/**
 * EmailNotifier — transport-backed implementation of the Notifier interface.
 *
 * Renders each notification through the templates module and hands the
 * result to an `EmailTransport` (Postmark in production — see
 * `postmark-transport.ts`). Delivery failures are logged but never thrown:
 * every caller fires and forgets, since a transition succeeds whether or not
 * mail is delivered.
 */
import type { FastifyBaseLogger } from 'fastify';

import type {
  EventCancelledNotification,
  EventReminderNotification,
  EventRsvpNotification,
  EventUpdatedNotification,
  AgentDecisionConfirmation,
  ApplicationDecisionNotification,
  MemberAddedNotification,
  NewApplicationNotification,
  NewNeedNotification,
  Notifier,
  ProjectUpdateNotification,
  PasswordResetNotification,
  WelcomeNotification,
} from './index.js';
import {
  renderEventCancelledEmail,
  renderEventReminderEmail,
  renderEventRsvpEmail,
  renderEventUpdatedEmail,
} from './event-templates.js';
import {
  renderPasswordResetEmail,
  renderWelcomeEmail,
} from './templates.js';
import {
  renderAgentDecisionConfirmationEmail,
  renderApplicationDecisionEmail,
  renderMemberAddedEmail,
  renderNewApplicationEmail,
  renderNewNeedEmail,
  renderProjectUpdateEmail,
} from './membership-templates.js';
import type { EmailAttachment, EmailTransport } from './transport.js';

/** Common shape of every template renderer's output. */
export interface RenderedEmail {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
  readonly attachments?: ReadonlyArray<EmailAttachment>;
}

export interface EmailNotifierOptions {
  /** Provider adapter (constructed at boot from env; a stub in tests). */
  readonly transport: EmailTransport;
  /** Sender address — RFC 5322 form, e.g. `"Code for Philly <notifications@…>"`. */
  readonly fromAddress: string;
  /** Public site host (no scheme), used to construct absolute URLs in email bodies. */
  readonly siteHost: string;
  /** Pino-style logger; only level methods are used. */
  readonly logger: FastifyBaseLogger;
}

export class EmailNotifier implements Notifier {
  readonly #transport: EmailTransport;
  readonly #from: string;
  readonly #siteHost: string;
  readonly #log: FastifyBaseLogger;

  constructor(opts: EmailNotifierOptions) {
    this.#transport = opts.transport;
    this.#from = opts.fromAddress;
    this.#siteHost = opts.siteHost;
    this.#log = opts.logger;
  }

  async notifyMemberAdded(n: MemberAddedNotification): Promise<{ delivered: boolean }> {
    const ctx = { kind: 'membership.added', project: n.projectSlug };
    if (!n.email) {
      this.#log.warn(ctx, 'member added: no email address; skipped');
      return { delivered: false };
    }
    return this.#deliver('member added', ctx, n.email, renderMemberAddedEmail(n, this.#siteHost));
  }

  async notifyNewApplication(n: NewApplicationNotification): Promise<{ delivered: boolean }> {
    const ctx = { kind: n.reminder ? 'application.reminder' : 'application.new', project: n.projectSlug };
    if (!n.email) {
      this.#log.warn(ctx, 'application notice: no email address; skipped');
      return { delivered: false };
    }
    return this.#deliver('application notice', ctx, n.email, renderNewApplicationEmail(n, this.#siteHost));
  }

  async notifyAgentDecisionConfirmation(n: AgentDecisionConfirmation): Promise<{ delivered: boolean }> {
    const ctx = { kind: `application.agent-${n.decision}`, project: n.projectSlug };
    if (!n.email) {
      this.#log.warn(ctx, 'agent decision confirmation: no email address; skipped');
      return { delivered: false };
    }
    return this.#deliver('agent decision confirmation', ctx, n.email, renderAgentDecisionConfirmationEmail(n, this.#siteHost));
  }

  async notifyApplicationDecision(n: ApplicationDecisionNotification): Promise<{ delivered: boolean }> {
    const ctx = { kind: `application.${n.outcome}`, project: n.projectSlug };
    if (!n.email) {
      this.#log.warn(ctx, 'application decision: no email address; skipped');
      return { delivered: false };
    }
    return this.#deliver('application decision', ctx, n.email, renderApplicationDecisionEmail(n, this.#siteHost));
  }

  async notifyProjectUpdate(n: ProjectUpdateNotification): Promise<{ delivered: boolean }> {
    const ctx = { kind: 'follower.update', project: n.projectSlug, number: n.number };
    if (!n.email) {
      this.#log.warn(ctx, 'follower update: no email address; skipped');
      return { delivered: false };
    }
    return this.#deliver('follower update', ctx, n.email, renderProjectUpdateEmail(n, this.#siteHost));
  }

  async notifyNewNeed(n: NewNeedNotification): Promise<{ delivered: boolean }> {
    const ctx = { kind: 'follower.need', project: n.projectSlug, roleId: n.roleId };
    if (!n.email) {
      this.#log.warn(ctx, 'follower need: no email address; skipped');
      return { delivered: false };
    }
    return this.#deliver('follower need', ctx, n.email, renderNewNeedEmail(n, this.#siteHost));
  }

  async notifyWelcomeOnSignup(n: WelcomeNotification): Promise<{ delivered: boolean }> {
    const ctx = { kind: 'auth.welcome', slug: n.slug };
    if (!n.email) {
      this.#log.warn(ctx, 'welcome: no email address; skipped');
      return { delivered: false };
    }
    return this.#deliver('welcome', ctx, n.email, renderWelcomeEmail(n, this.#siteHost));
  }

  async notifyPasswordReset(n: PasswordResetNotification): Promise<{ delivered: boolean }> {
    const ctx = { kind: 'auth.password-reset', slug: n.slug };
    if (!n.email) {
      this.#log.warn(ctx, 'password-reset: no email address; skipped');
      return { delivered: false };
    }
    return this.#deliver(
      'password-reset',
      ctx,
      n.email,
      renderPasswordResetEmail(n, this.#siteHost),
    );
  }

  async notifyEventRsvp(n: EventRsvpNotification): Promise<{ delivered: boolean }> {
    const ctx = { kind: 'event.rsvp', event: n.event.slug };
    if (!n.email) {
      this.#log.warn(ctx, 'event rsvp: no email address; skipped');
      return { delivered: false };
    }
    return this.#deliver('event rsvp', ctx, n.email, renderEventRsvpEmail(n, this.#siteHost));
  }

  async notifyEventUpdated(n: EventUpdatedNotification): Promise<{ delivered: boolean }> {
    const ctx = { kind: 'event.updated', event: n.event.slug };
    if (!n.email) {
      this.#log.warn(ctx, 'event updated: no email address; skipped');
      return { delivered: false };
    }
    return this.#deliver('event updated', ctx, n.email, renderEventUpdatedEmail(n, this.#siteHost));
  }

  async notifyEventCancelled(n: EventCancelledNotification): Promise<{ delivered: boolean }> {
    const ctx = { kind: 'event.cancelled', event: n.event.slug };
    if (!n.email) {
      this.#log.warn(ctx, 'event cancelled: no email address; skipped');
      return { delivered: false };
    }
    return this.#deliver('event cancelled', ctx, n.email, renderEventCancelledEmail(n, this.#siteHost));
  }

  async notifyEventReminder(n: EventReminderNotification): Promise<{ delivered: boolean }> {
    const ctx = { kind: `event.reminder.${n.kind}`, event: n.event.slug };
    if (!n.email) {
      this.#log.warn(ctx, 'event reminder: no email address; skipped');
      return { delivered: false };
    }
    return this.#deliver('event reminder', ctx, n.email, renderEventReminderEmail(n, this.#siteHost));
  }

  /**
   * Shared send path. The transport's only failure shape is a throw (the
   * Postmark SDK raises on every non-2xx), so one catch covers network
   * blips and provider rejections alike; the `err` field carries the
   * provider's code/status for operators to tell them apart.
   */
  async #deliver(
    label: string,
    ctx: Record<string, unknown>,
    to: string,
    tpl: RenderedEmail,
  ): Promise<{ delivered: boolean }> {
    try {
      const { messageId } = await this.#transport.send({
        from: this.#from,
        to,
        subject: tpl.subject,
        text: tpl.text,
        html: tpl.html,
        ...(tpl.attachments ? { attachments: tpl.attachments } : {}),
      });
      this.#log.info({ ...ctx, messageId }, `${label}: email queued for delivery`);
      return { delivered: true };
    } catch (err) {
      this.#log.error({ ...ctx, err }, `${label}: email send failed`);
      return { delivered: false };
    }
  }
}
