/**
 * Email templates for project membership notices
 * (specs/behaviors/project-membership.md → Notifications).
 *
 * Every body is built from plain-text blocks: user text (an offer, a note)
 * is escaped and shown with its line breaks, never rendered as markdown and
 * never turned into a link by us.
 */
import type {
  AgentDecisionConfirmation,
  ApplicationDecisionNotification,
  MemberAddedNotification,
  NewApplicationNotification,
  NewNeedNotification,
  ProjectUpdateNotification,
} from './index.js';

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

function accountAge(createdAt: string, now: Date): string {
  const days = Math.floor((now.getTime() - Date.parse(createdAt)) / 86_400_000);
  if (days < 1) return 'today';
  if (days < 60) return `${days} day${days === 1 ? '' : 's'} ago`;
  const months = Math.floor(days / 30);
  if (months < 24) return `${months} months ago`;
  return `${Math.floor(days / 365)} years ago`;
}

export function renderNewApplicationEmail(
  n: NewApplicationNotification,
  siteHost: string,
  now: Date = new Date(),
): MembershipEmail {
  const url = `${projectUrl(siteHost, n.projectSlug)}/applications`;
  const facts = [
    `Joined Code for Philly ${accountAge(n.facts.accountCreatedAt, now)}`,
    n.facts.hasGitHubLink ? 'GitHub linked' : 'No GitHub linked',
    n.facts.memberOf.length > 0
      ? `Member of: ${n.facts.memberOf.map((p) => p.title).join(', ')}`
      : 'Not on any other project',
  ].join(' · ');
  const blocks: Block[] = [
    {
      p: n.reminder
        ? `Reminder: ${n.applicantName} applied to ${n.projectTitle} two weeks ago and is still waiting for an answer. Applications close by themselves 30 days after they arrive.`
        : `${n.applicantName} applied to join ${n.projectTitle}.`,
    },
    { p: facts },
    { p: n.needs.length > 0 ? `Needs picked: ${n.needs.join(', ')}` : 'No need picked.' },
  ];
  if (n.offer) blocks.push({ p: 'What they offered:' }, { quote: n.offer });
  blocks.push(
    { link: url, label: 'Accept or close the application' },
    { link: `https://${siteHost}/members/${encodeURIComponent(n.applicantSlug)}`, label: `${n.applicantName}'s profile` },
  );
  return renderBlocks(
    n.reminder ? `Still waiting: ${n.applicantName}'s application to ${n.projectTitle}` : `New application to ${n.projectTitle}`,
    blocks,
    `You're receiving this because you're an admin of ${n.projectTitle} on Code for Philly.`,
  );
}

export function renderApplicationDecisionEmail(n: ApplicationDecisionNotification, siteHost: string): MembershipEmail {
  const url = projectUrl(siteHost, n.projectSlug);
  const footer = `You're receiving this because you applied to ${n.projectTitle} on Code for Philly.`;
  if (n.outcome === 'accepted') {
    const blocks: Block[] = [
      { p: `Hi ${n.fullName}, welcome to ${n.projectTitle}! Your application was accepted and you're now a member.` },
    ];
    if (n.chatChannel) {
      blocks.push({ p: `The project talks in #${n.chatChannel} on the Code for Philly Slack.` }, {
        link: `https://${siteHost}/chat?channel=${encodeURIComponent(n.chatChannel)}`,
        label: `Open #${n.chatChannel}`,
      });
    }
    blocks.push({ link: url, label: 'Open the project' });
    return renderBlocks(`Welcome to ${n.projectTitle}`, blocks, footer);
  }
  if (n.outcome === 'closed') {
    const blocks: Block[] = [
      { p: `Hi ${n.fullName}, thanks for applying to ${n.projectTitle}. The project isn't taking this on right now.` },
    ];
    if (n.note) blocks.push({ p: 'A note from the project:' }, { quote: n.note });
    blocks.push(
      { p: "You're still following the project, so you'll hear about its updates and new needs." },
      { link: url, label: 'Open the project' },
    );
    return renderBlocks(`About your application to ${n.projectTitle}`, blocks, footer);
  }
  return renderBlocks(
    `About your application to ${n.projectTitle}`,
    [
      { p: `Hi ${n.fullName}, no one at ${n.projectTitle} got to your application in time, so it has closed after 30 days.` },
      { p: "You can apply again whenever you like, and you're still following the project." },
      { link: url, label: 'Open the project' },
    ],
    footer,
  );
}

/**
 * To the project admin an agent named: "The ops bot recorded that you
 * accepted …", with a link to the Applications screen, so a decision they
 * did not make surfaces at once (authorization.md → On behalf of a project admin).
 */
export function renderAgentDecisionConfirmationEmail(n: AgentDecisionConfirmation, siteHost: string): MembershipEmail {
  const verb = n.decision === 'accepted' ? 'accepted' : 'closed';
  const what =
    n.decision === 'accepted'
      ? `accepted ${n.applicantName}'s application to ${n.projectTitle}; they are now a member`
      : `closed ${n.applicantName}'s application to ${n.projectTitle}; they are still following the project`;
  return renderBlocks(
    `The ops bot recorded that you ${verb} an application to ${n.projectTitle}`,
    [
      { p: `Hi ${n.fullName}, the ops bot (${n.agentName}) recorded in your name that you ${what}.` },
      {
        p:
          "If you didn't say so, tell the organizers. " +
          (n.decision === 'accepted'
            ? 'You can undo it by removing the member from the project.'
            : 'You can undo it by adding the person to the project directly.'),
      },
      { link: `${projectUrl(siteHost, n.projectSlug)}/applications`, label: 'Open the Applications screen' },
    ],
    `You're receiving this because you are an admin of ${n.projectTitle} and your Slack account is linked to Code for Philly.`,
  );
}
