import { useState } from 'react';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithRouter, mockPaginated } from './test-utils.js';
import { AppHeader } from '../src/components/AppHeader.js';
import { AuthProvider } from '../src/hooks/useAuth.js';
import { NetworkErrorProvider } from '../src/components/NetworkErrorBanner.js';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { STAFF_ME, USER_ME } from './event-fixtures.js';

function Wrapped() {
  // The account menu's pending-claims count is a query (staff only).
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return (
    <NetworkErrorProvider>
      <QueryClientProvider client={client}>
        <AuthProvider>
          <AppHeader />
        </AuthProvider>
      </QueryClientProvider>
    </NetworkErrorProvider>
  );
}

describe('AppHeader', () => {
  beforeEach(() => {
    // Default: anonymous user (404 on /api/auth/me)
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, { status: 404 }),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders a labelled home link with the logo image', async () => {
    renderWithRouter(<Wrapped />);
    const home = screen.getByRole('link', { name: /code for philly home/i });
    expect(home).toBeInTheDocument();
    expect(home).toHaveAttribute('href', '/');
    expect(home.querySelector('img')).toHaveAttribute('alt', 'Code for Philly');
  });

  it('renders primary nav links', async () => {
    renderWithRouter(<Wrapped />);
    const nav = screen.getByRole('navigation', { name: /primary navigation/i });
    expect(screen.getByRole('link', { name: 'Projects' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Help Wanted' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Members' })).toBeInTheDocument();
    expect(within(nav).getByRole('button', { name: 'About' })).toBeInTheDocument();

    // The Volunteer CTA lives in the utility cluster, not the content nav —
    // it is the rightmost header element (specs/behaviors/app-shell.md).
    const volunteer = screen.getByRole('link', { name: 'Volunteer' });
    expect(volunteer).toHaveAttribute('href', '/volunteer');
    expect(nav).not.toContainElement(volunteer);
  });

  it('renders the GitHub link in the utility cluster', async () => {
    renderWithRouter(<Wrapped />);
    const gh = screen.getByRole('link', {
      name: 'Code for Philly on GitHub (opens in new tab)',
    });
    expect(gh).toHaveAttribute('href', 'https://github.com/CodeForPhilly');
    expect(gh).toHaveAttribute('target', '_blank');
    expect(gh).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('shows Sign in button(s) when anonymous', async () => {
    renderWithRouter(<Wrapped />);
    await waitFor(() => {
      // The header renders both desktop and mobile auth controls, so there
      // may be multiple "Sign in" links (one per breakpoint variant)
      const signInLinks = screen.getAllByRole('link', { name: 'Sign in' });
      expect(signInLinks.length).toBeGreaterThanOrEqual(1);
      expect(signInLinks[0]).toHaveAttribute('href', '/login');
    });
  });

  it('opens the About dropdown on click', async () => {
    const user = userEvent.setup();
    renderWithRouter(<Wrapped />);

    // The trigger's visible text is its accessible name — no aria-label.
    const aboutBtn = screen.getByRole('button', { name: 'About' });
    await user.click(aboutBtn);

    await waitFor(() => {
      expect(screen.getByText('Mission')).toBeInTheDocument();
      expect(screen.getByText('Leadership')).toBeInTheDocument();
      expect(screen.getByText('Sponsor')).toBeInTheDocument();
    });
  });

  it('opens and closes the mobile sheet', async () => {
    const user = userEvent.setup();
    renderWithRouter(<Wrapped />);

    const hamburger = screen.getByRole('button', { name: /open navigation menu/i });
    expect(hamburger).toBeInTheDocument();
    // aria-expanded is supplied by Radix's Dialog.Trigger, not hand-written.
    expect(hamburger).toHaveAttribute('aria-expanded', 'false');

    // Open
    await user.click(hamburger);

    await waitFor(() => {
      // Sheet content includes "Mobile navigation" aria-label
      expect(screen.getByRole('navigation', { name: /mobile navigation/i })).toBeInTheDocument();
    });
    expect(hamburger).toHaveAttribute('aria-expanded', 'true');

    // Close via Escape key
    await user.keyboard('{Escape}');

    await waitFor(() => {
      expect(screen.queryByRole('navigation', { name: /mobile navigation/i })).not.toBeInTheDocument();
    });
  });

  it('gives the mobile sheet dialog an accessible name', async () => {
    const user = userEvent.setup();
    renderWithRouter(<Wrapped />);

    await user.click(screen.getByRole('button', { name: /open navigation menu/i }));

    const dialog = await screen.findByRole('dialog', { name: 'Menu' });
    expect(dialog).toBeInTheDocument();
  });

  it('marks up both navs as lists', async () => {
    const user = userEvent.setup();
    renderWithRouter(<Wrapped />);

    const desktop = screen.getByRole('navigation', { name: /primary navigation/i });
    expect(within(desktop).getByRole('list')).toBeInTheDocument();
    // Projects, Events, Help Wanted, Members, About
    const items = within(desktop).getAllByRole('listitem');
    expect(items).toHaveLength(5);
    expect(items.map((li) => li.textContent?.trim())).toEqual([
      'Projects',
      'Events',
      'Help Wanted',
      'Members',
      expect.stringMatching(/^About/),
    ]);

    await user.click(screen.getByRole('button', { name: /open navigation menu/i }));
    const mobile = await screen.findByRole('navigation', { name: /mobile navigation/i });
    // Three groups: primary, About, and the GitHub/Volunteer tail.
    expect(within(mobile).getAllByRole('list')).toHaveLength(3);
    expect(
      within(mobile).getByRole('heading', { name: 'About', level: 3 }),
    ).toBeInTheDocument();
  });

  it('lists GitHub and Volunteer in the mobile sheet', async () => {
    const user = userEvent.setup();
    renderWithRouter(<Wrapped />);

    await user.click(screen.getByRole('button', { name: /open navigation menu/i }));

    const nav = await screen.findByRole('navigation', { name: /mobile navigation/i });
    // Regex, not an exact string: the sr-only cue is a separate text node and
    // accname implementations differ on whether they insert a separator.
    expect(
      within(nav).getByRole('link', { name: /^GitHub\s*\(opens in new tab\)$/ }),
    ).toHaveAttribute('href', 'https://github.com/CodeForPhilly');
    expect(within(nav).getByRole('link', { name: 'Volunteer' })).toHaveAttribute(
      'href',
      '/volunteer',
    );
  });

  it('closes the mobile sheet when a sheet link navigates', async () => {
    const user = userEvent.setup();
    renderWithRouter(<Wrapped />);

    await user.click(screen.getByRole('button', { name: /open navigation menu/i }));
    const nav = await screen.findByRole('navigation', { name: /mobile navigation/i });

    await user.click(within(nav).getByRole('link', { name: 'Members' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Menu' })).not.toBeInTheDocument();
    });
  });

  it('closes the mobile sheet when the inline search navigates', async () => {
    const user = userEvent.setup();
    renderWithRouter(<Wrapped />);

    await user.click(screen.getByRole('button', { name: /open navigation menu/i }));
    const dialog = await screen.findByRole('dialog', { name: 'Menu' });

    // Scope to the sheet: jsdom applies no breakpoints, so the desktop
    // search box is in the DOM too.
    await user.type(
      within(dialog).getByRole('combobox', { name: /search the site/i }),
      'civic{Enter}',
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Menu' })).not.toBeInTheDocument();
    });
  });

  it('closes the mobile sheet when a search result is clicked', async () => {
    const json = (body: unknown) =>
      Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    vi.spyOn(globalThis, 'fetch').mockImplementation(((input: string) => {
      if (input.startsWith('/api/projects')) {
        return json(mockPaginated([{ slug: 'civic-app', title: 'Civic App' }]));
      }
      if (input.startsWith('/api/people') || input.startsWith('/api/tags')) {
        return json(mockPaginated([]));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    }) as typeof fetch);
    const user = userEvent.setup();
    renderWithRouter(<Wrapped />);

    await user.click(screen.getByRole('button', { name: /open navigation menu/i }));
    const dialog = await screen.findByRole('dialog', { name: 'Menu' });

    await user.type(
      within(dialog).getByRole('combobox', { name: /search the site/i }),
      'civic',
    );
    const option = await within(dialog).findByRole(
      'option',
      { name: 'Civic App' },
      { timeout: 3000 },
    );
    await user.click(option);

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Menu' })).not.toBeInTheDocument();
    });
  });
  describe('staff tools: account claims', () => {
    const json = (body: unknown) =>
      Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    const claim = (n: number) => ({
      requestId: `req-${n}`,
      type: 'pre-onboarding',
      claimedSlug: `old-member-${n}`,
      claimedPersonId: null,
      claimedPerson: null,
      requesterGithubLogin: `someone-${n}`,
      requesterPersonId: null,
      requesterPerson: null,
      evidence: 'A note.',
      submittedAt: '2026-11-01T00:00:00Z',
    });
    function mockAs(me: unknown, pending: number) {
      const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(((input: string) => {
        if (input.startsWith('/api/auth/me')) return json(me);
        if (input === '/api/staff/account-claim/queue') {
          return json({ success: true, data: Array.from({ length: pending }, (_, i) => claim(i)) });
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      }) as typeof fetch);
      return spy;
    }

    it('links the queue beside the roster, with the pending count on the item and the menu button', async () => {
      mockAs(STAFF_ME, 2);
      const user = userEvent.setup();
      renderWithRouter(<Wrapped />);

      const [trigger] = await screen.findAllByRole('button', {
        name: 'Account menu for Staff Person, 2 account claims pending',
      });
      await user.click(trigger!);
      const item = await screen.findByRole('menuitem', { name: 'Account claims, 2 pending' });
      expect(item).toHaveAttribute('href', '/staff/account-claim');
      expect(screen.getByRole('menuitem', { name: 'Members roster' })).toBeInTheDocument();
    });

    it('shows no count when nothing is pending', async () => {
      mockAs(STAFF_ME, 0);
      const user = userEvent.setup();
      renderWithRouter(<Wrapped />);

      const [trigger] = await screen.findAllByRole('button', { name: 'Account menu for Staff Person' });
      await user.click(trigger!);
      expect(await screen.findByRole('menuitem', { name: 'Account claims' })).toHaveAttribute('href', '/staff/account-claim');
    });

    it('never fetches the queue or shows the link for a member who is not staff', async () => {
      const spy = mockAs(USER_ME, 3);
      const user = userEvent.setup();
      renderWithRouter(<Wrapped />);

      const [trigger] = await screen.findAllByRole('button', { name: 'Account menu for Member Person' });
      await user.click(trigger!);
      await screen.findByRole('menuitem', { name: 'My profile' });
      expect(screen.queryByRole('menuitem', { name: /account claims/i })).not.toBeInTheDocument();
      expect(spy.mock.calls.some(([u]) => String(u).includes('/api/staff/'))).toBe(false);
    });
  });
});
