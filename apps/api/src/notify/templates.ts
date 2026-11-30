/**
 * Email templates for account notifications (welcome, password reset).
 *
 * Plain-text + HTML versions of each message. Bodies are interpolated
 * inline; they're short enough that a template engine would be more
 * overhead than the strings themselves. URLs are absolute (resolved
 * against the configured siteHost) so links work from email clients.
 */
import type { PasswordResetNotification, WelcomeNotification } from './index.js';

export interface WelcomeTemplate {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

export interface PasswordResetTemplate {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

/** Escape characters that have HTML meaning. Minimal but correct for our payloads. */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderWelcomeEmail(
  n: WelcomeNotification,
  siteHost: string,
): WelcomeTemplate {
  const profileUrl = `https://${siteHost}/members/${encodeURIComponent(n.slug)}`;
  const projectsUrl = `https://${siteHost}/projects`;
  const helpWantedUrl = `https://${siteHost}/help-wanted`;
  const subject = `Welcome to Code for Philly, ${n.fullName}`;

  const text = [
    `Hey ${n.fullName} — welcome to Code for Philly!`,
    '',
    `You're signed in. A few places to start:`,
    `  - Your profile: ${profileUrl}`,
    `  - Browse projects: ${projectsUrl}`,
    `  - Help wanted: ${helpWantedUrl}`,
    '',
    `Code for Philly's community lives in Slack — most coordination happens there.`,
    `Drop into #welcome to introduce yourself.`,
    '',
    `— Code for Philly`,
  ].join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
<body style="font-family: system-ui, sans-serif; max-width: 32rem; margin: 0 auto; padding: 1rem; color: #111;">
  <p>Hey <strong>${escapeHtml(n.fullName)}</strong> — welcome to Code for Philly!</p>
  <p>You're signed in. A few places to start:</p>
  <ul>
    <li><a href="${profileUrl}">Your profile</a></li>
    <li><a href="${projectsUrl}">Browse projects</a></li>
    <li><a href="${helpWantedUrl}">Help wanted</a></li>
  </ul>
  <p>
    Code for Philly's community lives in Slack — most coordination happens there.
    Drop into #welcome to introduce yourself.
  </p>
  <hr style="border: none; border-top: 1px solid #eee; margin: 2rem 0;">
  <p style="color: #666; font-size: 0.875rem;">
    You're receiving this because you just signed in to Code for Philly with GitHub.
  </p>
</body>
</html>`;

  return { subject, text, html };
}

export function renderPasswordResetEmail(
  n: PasswordResetNotification,
  siteHost: string,
): PasswordResetTemplate {
  const resetUrl = `https://${siteHost}/login/reset?token=${encodeURIComponent(n.token)}`;
  const subject = `Reset your Code for Philly password`;
  const expiresDate = new Date(n.expiresAt);
  const expiresHuman = expiresDate.toLocaleString('en-US', {
    timeZone: 'UTC',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  const text = [
    `Hey ${n.fullName},`,
    '',
    `Someone requested a password reset for your Code for Philly account.`,
    `If that was you, click the link below to set a new password.`,
    `If it wasn't, you can safely ignore this email — your account is fine.`,
    '',
    `Reset link: ${resetUrl}`,
    '',
    `This link expires at ${expiresHuman} UTC (about 1 hour from when we sent it).`,
    '',
    `If you've forgotten your password and have a GitHub account that uses the same email,`,
    `you can also sign in directly with GitHub at https://${siteHost}/login.`,
    '',
    `— Code for Philly`,
  ].join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
<body style="font-family: system-ui, sans-serif; max-width: 32rem; margin: 0 auto; padding: 1rem; color: #111;">
  <p>Hey <strong>${escapeHtml(n.fullName)}</strong>,</p>
  <p>
    Someone requested a password reset for your Code for Philly account.
    If that was you, click the button below to set a new password.
    If it wasn't, you can safely ignore this email — your account is fine.
  </p>
  <p style="text-align: center; margin: 1.5rem 0;">
    <a href="${resetUrl}" style="display: inline-block; padding: 0.75rem 1.5rem; background: #0366d6; color: white; text-decoration: none; border-radius: 0.25rem;">
      Reset password
    </a>
  </p>
  <p style="color: #666; font-size: 0.875rem;">
    Or paste this link into your browser:<br>
    <a href="${resetUrl}" style="word-break: break-all;">${escapeHtml(resetUrl)}</a>
  </p>
  <p style="color: #666; font-size: 0.875rem;">
    This link expires at ${escapeHtml(expiresHuman)} UTC (about 1 hour from when we sent it).
  </p>
  <hr style="border: none; border-top: 1px solid #eee; margin: 2rem 0;">
  <p style="color: #666; font-size: 0.875rem;">
    Already have a GitHub account that uses the same email? You can sign in
    directly with GitHub at <a href="https://${siteHost}/login">https://${siteHost}/login</a>
    instead.
  </p>
</body>
</html>`;

  return { subject, text, html };
}
