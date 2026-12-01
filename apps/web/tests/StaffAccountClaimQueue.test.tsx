/**
 * /staff/account-claim — each card says which GitHub user wants to sign in as
 * which member, what approve does, and when approve is not possible
 * (specs/screens/staff-account-claim-queue.md).
 *
 * Every name, login and address here is invented; none is a real member's.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { mockOk, renderScreen } from './test-utils.js';
import { StaffAccountClaimQueue } from '../src/pages/StaffAccountClaimQueue.js';
import { AuthProvider } from '../src/hooks/useAuth.js';
import type { AccountClaimQueueItem } from '../src/lib/api.js';
import { STAFF_ME, USER_ME, json } from './event-fixtures.js';

function item(over: Partial<AccountClaimQueueItem>): AccountClaimQueueItem {
  return {
    requestId: 'req-1',
    type: 'pre-onboarding',
    claimedSlug: 'old-member',
    claimedPersonId: 'p-old',
    claimedPerson: {
      slug: 'old-member',
      fullName: 'Old Member',
      createdAt: '2017-03-02T00:00:00Z',
      imported: true,
      githubLogin: null,
      memberOfCount: 2,
      isAgent: false,
    },
    requesterGithubLogin: 'old-member-gh',
    requesterPersonId: null,
    requesterPerson: null,
    evidence: 'I ran the example project in 2017. Reach me at someone@example.org.',
    submittedAt: '2026-11-01T00:00:00Z',
    ...over,
  };
}

const RESOLVED = item({});
const UNRESOLVED = item({
  requestId: 'req-2',
  claimedSlug: 'nobody-here',
  claimedPersonId: null,
  claimedPerson: null,
  requesterGithubLogin: 'stranger-gh',
});
const MERGE = item({
  requestId: 'req-3',
  type: 'post-onboarding-merge',
  claimedSlug: 'older-self',
  claimedPersonId: 'p-older',
  claimedPerson: { ...RESOLVED.claimedPerson!, slug: 'older-self', fullName: 'Older Self', memberOfCount: 1 },
  requesterGithubLogin: 'newer-gh',
  requesterPersonId: 'p-new',
  requesterPerson: { slug: 'newer-self', fullName: 'Newer Self', createdAt: '2026-10-01T00:00:00Z' },
});
const LINKED = item({
  requestId: 'req-4',
  claimedSlug: 'taken',
  claimedPerson: { ...RESOLVED.claimedPerson!, slug: 'taken', fullName: 'Taken Member', githubLogin: 'taken-gh' },
  requesterGithubLogin: 'other-gh',
});

function mockFetch(me: unknown, items: AccountClaimQueueItem[]) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(((input: string, init?: RequestInit) => {
    if (input.startsWith('/api/auth/me')) return json(me);
    if (input === '/api/staff/account-claim/queue') return json(mockOk(items));
    const m = /^\/api\/staff\/account-claim\/([^/]+)\/(approve|deny)$/.exec(input);
    if (m && init?.method === 'POST') return json(mockOk({ requestId: m[1], status: m[2] === 'approve' ? 'approved' : 'denied' }));
    return json({ success: false, error: { code: 'not_found', message: 'Not found' } }, 404);
  }) as typeof fetch);
}

function render() {
  return renderScreen(
    <AuthProvider>
      <Routes>
        <Route path="/staff/account-claim" element={<StaffAccountClaimQueue />} />
        <Route path="/404" element={<p>Not found page</p>} />
      </Routes>
    </AuthProvider>,
    { initialEntries: ['/staff/account-claim'] },
  );
}

const card = async (requestId: string) => {
  await screen.findAllByRole('heading', { level: 2 });
  return (document.querySelector(`[data-testid="claim-${requestId}"]`) as HTMLElement | null)!;
};

describe('StaffAccountClaimQueue', () => {
  afterEach(() => vi.restoreAllMocks());

  it('names the GitHub user and the member, both linked, with the member facts and what approve does', async () => {
    mockFetch(STAFF_ME, [RESOLVED]);
    render();

    const heading = await screen.findByRole('heading', { level: 2 });
    expect(heading).toHaveTextContent('GitHub user @old-member-gh wants to sign in as Old Member (old-member).');
    const gh = within(heading).getByRole('link', { name: '@old-member-gh on GitHub (opens in new tab)' });
    expect(gh).toHaveAttribute('href', 'https://github.com/old-member-gh');
    expect(gh).toHaveAttribute('target', '_blank');
    expect(within(heading).getByRole('link', { name: 'Old Member' })).toHaveAttribute('href', '/members/old-member');

    const c = await card('req-1');
    expect(c).toHaveTextContent('Imported from the old site');
    expect(c).toHaveTextContent('Member of 2 projects');
    expect(c).toHaveTextContent('Not linked to GitHub');
    expect(c).toHaveTextContent('Approve: @old-member-gh signs in as old-member from now on');
    expect(within(c).getByText(/Reach me at someone@example.org/)).toBeInTheDocument();
    expect(within(c).getByRole('button', { name: 'Approve @old-member-gh as old-member' })).toBeEnabled();

    // The note field says where the note goes, and that a denial is not emailed.
    const note = within(c).getByRole('textbox', { name: 'Staff note (optional)' });
    expect(note).toHaveAccessibleDescription(/public commit log.*not sent to the requester/);
  });

  it('says when no member has the username, and leaves only Deny', async () => {
    mockFetch(STAFF_ME, [UNRESOLVED]);
    render();

    const heading = await screen.findByRole('heading', { level: 2 });
    expect(heading).toHaveTextContent('wants to sign in as the username nobody-here.');
    expect(within(heading).getAllByRole('link')).toHaveLength(1);
    const c = await card('req-2');
    expect(within(c).getByRole('note')).toHaveTextContent('No member has this username.');
    expect(within(c).getByRole('button', { name: 'Approve @stranger-gh as nobody-here' })).toBeDisabled();
    expect(within(c).getByRole('button', { name: 'Deny @stranger-gh as nobody-here' })).toBeEnabled();
    expect(c).not.toHaveTextContent('Approve: ');
  });

  it('says a merge in words, naming the account approve deletes', async () => {
    mockFetch(STAFF_ME, [MERGE]);
    render();

    const heading = await screen.findByRole('heading', { level: 2 });
    expect(heading).toHaveTextContent(
      'GitHub user @newer-gh, now signed in as Newer Self (newer-self), wants to merge into Older Self (older-self).',
    );
    const c = await card('req-3');
    expect(c).toHaveTextContent('Approve: newer-self is merged into older-self and deleted');
  });

  it('blocks approve for a member already linked to GitHub', async () => {
    mockFetch(STAFF_ME, [LINKED]);
    render();

    const c = await card('req-4');
    await waitFor(() => expect(within(c).getByRole('note')).toHaveTextContent('already linked to GitHub @taken-gh'));
    expect(within(c).getByRole('button', { name: 'Approve @other-gh as taken' })).toBeDisabled();
  });

  it('sends the staff note with a denial', async () => {
    const spy = mockFetch(STAFF_ME, [RESOLVED]);
    const user = userEvent.setup();
    render();

    const c = await card('req-1');
    await user.type(within(c).getByRole('textbox', { name: 'Staff note (optional)' }), 'Could not verify.');
    await user.click(within(c).getByRole('button', { name: 'Deny @old-member-gh as old-member' }));
    await waitFor(() => {
      const call = spy.mock.calls.find(([u]) => u === '/api/staff/account-claim/req-1/deny');
      expect(call).toBeDefined();
      expect(JSON.parse(String(call![1]!.body))).toEqual({ reason: 'Could not verify.' });
    });
  });

  it('sends a member who is not staff to the 404 page without fetching the queue', async () => {
    const spy = mockFetch(USER_ME, [RESOLVED]);
    render();

    expect(await screen.findByText('Not found page')).toBeInTheDocument();
    expect(spy.mock.calls.some(([u]) => String(u).includes('/api/staff/'))).toBe(false);
  });
});
