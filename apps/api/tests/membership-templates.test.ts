/**
 * Membership email templates (specs/behaviors/project-membership.md →
 * Notifications): who added you, follower email with its mute link, and
 * user text shown as escaped plain text.
 */
import { describe, expect, it } from 'vitest';

import {
  renderMemberAddedEmail,
  renderNewNeedEmail,
  renderProjectUpdateEmail,
} from '../src/notify/membership-templates.js';

const HOST = 'example.org';
const base = { email: 'pat@example.org', fullName: 'Pat Example', projectTitle: 'Proj', projectSlug: 'proj' };

describe('membership email templates', () => {
  it('the added notice says who added them and how to leave', () => {
    const e = renderMemberAddedEmail({ ...base, addedByName: 'Ada Admin' }, HOST);
    expect(e.subject).toBe("You've been added to Proj");
    expect(e.text).toContain('Ada Admin added you as a member of Proj');
    expect(e.text).toContain('leave the project from that page');
    expect(e.text).toContain('https://example.org/projects/proj');
  });

  it('follower email links the post and the project page, where Mute lives', () => {
    const u = renderProjectUpdateEmail({ ...base, number: 4, authorName: 'Ben', excerpt: 'Shipped it.' }, HOST);
    expect(u.text).toContain('https://example.org/projects/proj/updates/4');
    expect(u.text).toMatch(/Mute these emails on the project page: https:\/\/example.org\/projects\/proj/);
    const n = renderNewNeedEmail({ ...base, roleId: 'r1', title: 'Designer', excerpt: 'Draw maps.' }, HOST);
    expect(n.subject).toBe('Proj needs help: Designer');
    expect(n.text).toContain('> Draw maps.');
  });

  it('escapes user text in HTML and never turns it into links', () => {
    const e = renderProjectUpdateEmail(
      { ...base, number: 1, authorName: 'Ben', excerpt: '<script>x</script> see https://spam.example' },
      HOST,
    );
    expect(e.html).not.toContain('<script>');
    expect(e.html).toContain('&lt;script&gt;');
    expect(e.html).not.toContain('href="https://spam.example"');
  });
});
