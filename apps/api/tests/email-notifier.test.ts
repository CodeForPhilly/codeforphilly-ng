/**
 * Tests for the transport-backed EmailNotifier (apps/api/src/notify/email-notifier.ts).
 *
 * Stubs the `EmailTransport` seam with a `vi.fn()` — verifies that the
 * notifier composes the right payload + handles delivery success/failure
 * (a transition succeeds whether or not mail is delivered).
 * The Postmark adapter behind that seam has its own test
 * (postmark-transport.test.ts).
 *
 * Template renderers are also exercised here with snapshot-style asserts
 * on the interpolated fields, since they're pure functions with simple
 * inputs.
 */
import { describe, expect, it, vi } from 'vitest';
import { EmailNotifier } from '../src/notify/email-notifier.js';
import { renderWelcomeEmail } from '../src/notify/templates.js';
import type { ApplicationDecisionNotification, MemberAddedNotification, WelcomeNotification } from '../src/notify/index.js';

const noopLogger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  trace: vi.fn(),
  fatal: vi.fn(),
  child: vi.fn(),
  level: 'info',
  // pino's BaseLogger has more; the notifier only touches info/warn/error so
  // the cast keeps the test surface narrow.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
} as any;

const baseAdded: MemberAddedNotification = {
  email: 'pat@example.org',
  fullName: 'Pat Example',
  projectTitle: 'SquadQuest',
  projectSlug: 'squadquest',
  addedByName: 'Ada Admin',
};

const baseClosed: ApplicationDecisionNotification = {
  email: 'pat@example.org',
  fullName: 'Pat Example',
  projectTitle: 'SquadQuest',
  projectSlug: 'squadquest',
  outcome: 'closed',
  note: 'Maybe next season.',
  chatChannel: null,
};

const baseWelcome: WelcomeNotification = {
  email: 'new-user@example.com',
  fullName: 'New User',
  slug: 'new-user',
};

function makeNotifier(transport: { send: ReturnType<typeof vi.fn> }): EmailNotifier {
  return new EmailNotifier({
    transport,
    fromAddress: 'Code for Philly <notifications@codeforphilly.org>',
    siteHost: 'codeforphilly.org',
    logger: noopLogger,
  });
}

describe('EmailNotifier.notifyMemberAdded', () => {
  it('sends via the transport and returns delivered:true', async () => {
    const send = vi.fn().mockResolvedValue({ messageId: 'msg-123' });
    const notifier = makeNotifier({ send });

    const result = await notifier.notifyMemberAdded(baseAdded);
    expect(result).toEqual({ delivered: true });
    expect(send).toHaveBeenCalledTimes(1);
    const arg = send.mock.calls[0]![0]!;
    expect(arg.to).toBe('pat@example.org');
    expect(arg.from).toContain('Code for Philly');
    expect(arg.subject).toContain('SquadQuest');
    expect(arg.text).toContain('Ada Admin');
  });

  it('returns delivered:false when the address is empty (no transport call)', async () => {
    const send = vi.fn();
    const notifier = makeNotifier({ send });

    const result = await notifier.notifyMemberAdded({ ...baseAdded, email: '' });
    expect(result).toEqual({ delivered: false });
    expect(send).not.toHaveBeenCalled();
  });

  it('returns delivered:false when the provider rejects the send', async () => {
    // Postmark surfaces API rejections (unverified sender, inactive
    // recipient, bad token) as thrown errors carrying code + statusCode.
    const send = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error('Sender signature not found'), { code: 400, statusCode: 422 }));
    const notifier = makeNotifier({ send });

    const result = await notifier.notifyMemberAdded(baseAdded);
    expect(result).toEqual({ delivered: false });
    expect(noopLogger.error).toHaveBeenCalled();
  });

  it('returns delivered:false when the transport throws', async () => {
    const send = vi.fn().mockRejectedValue(new Error('network blip'));
    const notifier = makeNotifier({ send });

    const result = await notifier.notifyMemberAdded(baseAdded);
    expect(result).toEqual({ delivered: false });
  });
});

describe('renderWelcomeEmail', () => {
  it('builds subject + text + html with the user fullName + slug', () => {
    const tpl = renderWelcomeEmail(baseWelcome, 'codeforphilly.org');
    expect(tpl.subject).toContain('New User');
    expect(tpl.text).toContain('Hey New User');
    expect(tpl.text).toContain('https://codeforphilly.org/members/new-user');
    expect(tpl.text).toContain('https://codeforphilly.org/projects');
    expect(tpl.html).toContain('<strong>New User</strong>');
    expect(tpl.html).toContain('href="https://codeforphilly.org/members/new-user"');
  });

  it('escapes HTML in fullName', () => {
    const tpl = renderWelcomeEmail(
      { ...baseWelcome, fullName: '<script>alert(1)</script>' },
      'codeforphilly.org',
    );
    expect(tpl.html).not.toContain('<script>');
    expect(tpl.html).toContain('&lt;script&gt;');
  });

  it('URL-encodes the slug for the profile link', () => {
    const tpl = renderWelcomeEmail(
      { ...baseWelcome, slug: 'name with spaces' },
      'codeforphilly.org',
    );
    expect(tpl.html).toContain('href="https://codeforphilly.org/members/name%20with%20spaces"');
  });
});

describe('EmailNotifier.notifyWelcomeOnSignup', () => {
  it('sends via the transport and returns delivered:true', async () => {
    const send = vi.fn().mockResolvedValue({ messageId: 'msg-welcome' });
    const notifier = makeNotifier({ send });

    const result = await notifier.notifyWelcomeOnSignup(baseWelcome);
    expect(result).toEqual({ delivered: true });
    expect(send).toHaveBeenCalledTimes(1);
    const arg = send.mock.calls[0]![0]!;
    expect(arg.to).toBe('new-user@example.com');
    expect(arg.subject).toContain('Welcome');
    expect(arg.text).toContain('New User');
    expect(arg.html).toContain('<strong>New User</strong>');
  });

  it('returns delivered:false when the provider rejects the send', async () => {
    const send = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error('Inactive recipient'), { code: 406, statusCode: 422 }));
    const notifier = makeNotifier({ send });
    const result = await notifier.notifyWelcomeOnSignup(baseWelcome);
    expect(result).toEqual({ delivered: false });
  });

  it('returns delivered:false when the SDK throws', async () => {
    const send = vi.fn().mockRejectedValue(new Error('network blip'));
    const notifier = makeNotifier({ send });
    const result = await notifier.notifyWelcomeOnSignup(baseWelcome);
    expect(result).toEqual({ delivered: false });
  });

  it('returns delivered:false on empty email (defensive)', async () => {
    const send = vi.fn();
    const notifier = makeNotifier({ send });
    const result = await notifier.notifyWelcomeOnSignup({ ...baseWelcome, email: '' });
    expect(result).toEqual({ delivered: false });
    expect(send).not.toHaveBeenCalled();
  });
});

describe('EmailNotifier.notifyApplicationDecision', () => {
  it('sends a close with the note, never calling it a rejection', async () => {
    const send = vi.fn().mockResolvedValue({ messageId: 'msg-456' });
    const notifier = makeNotifier({ send });

    const result = await notifier.notifyApplicationDecision(baseClosed);
    expect(result).toEqual({ delivered: true });
    const arg = send.mock.calls[0]![0]!;
    expect(arg.text).toContain("isn't taking this on right now");
    expect(arg.text).toContain('Maybe next season.');
    expect(arg.text).toContain('still following');
    expect(`${arg.subject} ${arg.text}`).not.toMatch(/reject|declin/i);
  });

  it('returns delivered:false on a missing address', async () => {
    const send = vi.fn();
    const notifier = makeNotifier({ send });
    const result = await notifier.notifyApplicationDecision({ ...baseClosed, email: '' });
    expect(result).toEqual({ delivered: false });
    expect(send).not.toHaveBeenCalled();
  });
});

