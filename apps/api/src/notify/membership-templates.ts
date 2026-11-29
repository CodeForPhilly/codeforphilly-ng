/**
 * Email templates for project membership notices
 * (specs/behaviors/project-membership.md → Notifications).
 *
 * Every body is built from plain-text blocks: user text (an offer, a note)
 * is escaped and shown with its line breaks, never rendered as markdown and
 * never turned into a link by us.
 */
import type { MemberAddedNotification, NewNeedNotification, ProjectUpdateNotification } from './index.js';

export interface MembershipEmail {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

/** A block of an email: a paragraph, a quoted piece of someone's text, or a link. */
export type Block =
  | { readonly p: string }
  | { readonly quote: string }
  | { readonly link: string; readonly label: string };

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function projectUrl(siteHost: string, projectSlug: string): string {
  return `https://${siteHost}/projects/${encodeURIComponent(projectSlug)}`;
}

/** Render blocks to the text and HTML bodies, with a footer saying why it was sent. */
export function renderBlocks(subject: string, blocks: readonly Block[], footer: string): MembershipEmail {
  const text = [
    ...blocks.map((b) =>
      'p' in b ? b.p : 'quote' in b ? b.quote.split('\n').map((l) => `> ${l}`).join('\n') : `${b.label}: ${b.link}`,
    ),
    `— Code for Philly`,
    '',
    footer,
  ].join('\n\n');

  const body = blocks
    .map((b) =>
      'p' in b
        ? `  <p>${escapeHtml(b.p)}</p>`
        : 'quote' in b
          ? `  <blockquote style="white-space: pre-wrap; border-left: 3px solid #ddd; margin: 0; padding-left: 0.75rem; color: #333;">${escapeHtml(b.quote)}</blockquote>`
          : `  <p><a href="${escapeHtml(b.link)}">${escapeHtml(b.label)}</a></p>`,
    )
    .join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
<body style="font-family: system-ui, sans-serif; max-width: 32rem; margin: 0 auto; padding: 1rem; color: #111;">
${body}
  <p>— Code for Philly</p>
  <hr style="border: none; border-top: 1px solid #eee; margin: 2rem 0;">
  <p style="color: #666; font-size: 0.875rem;">${escapeHtml(footer)}</p>
</body>
</html>`;

  return { subject, text, html };
}

export function renderMemberAddedEmail(n: MemberAddedNotification, siteHost: string): MembershipEmail {
  const url = projectUrl(siteHost, n.projectSlug);
  return renderBlocks(
    `You've been added to ${n.projectTitle}`,
    [
      { p: `Hi ${n.fullName}, ${n.addedByName} added you as a member of ${n.projectTitle} on Code for Philly.` },
      { p: `You're listed on the project page now. If this isn't for you, you can leave the project from that page at any time.` },
      { link: url, label: 'Open the project' },
    ],
    `You're receiving this because a project admin added you to ${n.projectTitle}.`,
  );
}

const FOLLOWER_FOOTER = (projectTitle: string): string =>
  `You're receiving this because you follow ${projectTitle} on Code for Philly. To stop these emails, choose "Mute emails" on the project page.`;

export function renderProjectUpdateEmail(n: ProjectUpdateNotification, siteHost: string): MembershipEmail {
  const url = projectUrl(siteHost, n.projectSlug);
  return renderBlocks(
    `${n.projectTitle}: update #${n.number}`,
    [
      { p: `${n.authorName} posted an update to ${n.projectTitle}:` },
      { quote: n.excerpt },
      { link: `${url}/updates/${n.number}`, label: 'Read the update' },
      { link: url, label: 'Mute these emails on the project page' },
    ],
    FOLLOWER_FOOTER(n.projectTitle),
  );
}

export function renderNewNeedEmail(n: NewNeedNotification, siteHost: string): MembershipEmail {
  const url = projectUrl(siteHost, n.projectSlug);
  return renderBlocks(
    `${n.projectTitle} needs help: ${n.title}`,
    [
      { p: `${n.projectTitle} posted a new need: ${n.title}.` },
      { quote: n.excerpt },
      { link: `${url}#help-wanted`, label: 'See the need and apply' },
      { link: url, label: 'Mute these emails on the project page' },
    ],
    FOLLOWER_FOOTER(n.projectTitle),
  );
}
