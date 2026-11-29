import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Routes, Route } from 'react-router';
import { renderScreen, mockOk, mockPaginated } from './test-utils.js';
import { ProjectDetail } from '../src/screens/ProjectDetail.js';
import { AuthProvider } from '../src/hooks/useAuth.js';

// Radix checkboxes measure themselves with ResizeObserver, which jsdom lacks.
globalThis.ResizeObserver ??= class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
};

const PROJECT = {
  id: 'p1',
  slug: 'sample-project',
  title: 'Sample Project',
  summary: 'A great project',
  overview: '# Hello',
  overviewHtml: '<h3>Hello</h3>',
  stage: 'prototyping',
  stageProgress: 0.4,
  followerCount: 0,
  hasActiveAdmin: true,
  viewer: null,
  memberships: [],
  openHelpWantedRoles: [],
  tags: { topic: [], tech: [{ namespace: 'tech', slug: 'react', title: 'React' }], event: [] },
  links: { usersUrl: 'https://example.com', developersUrl: null, chatChannel: 'sample' },
  counts: { updates: 0, buzz: 0, members: 0, followers: 0 },
  permissions: {
    canEdit: false,
    canManageMembers: false,
    canReviewApplications: false,
    canFollow: false,
    canApply: false,
    canPostUpdate: false,
    canLogBuzz: false,
    canPostHelpWanted: false,
    canDelete: false,
  },
  featured: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-05-10T00:00:00Z',
};

describe('ProjectDetail', () => {
  beforeEach(() => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(((input: string) => {
      if (input.startsWith('/api/auth/me')) return Promise.resolve(new Response(null, { status: 404 }));
      if (input.includes('/api/projects/sample-project/updates')) {
        return Promise.resolve(new Response(JSON.stringify(mockPaginated([])), { status: 200, headers: { 'content-type': 'application/json' } }));
      }
      if (input.includes('/api/projects/sample-project/buzz')) {
        return Promise.resolve(new Response(JSON.stringify(mockPaginated([])), { status: 200, headers: { 'content-type': 'application/json' } }));
      }
      if (input.includes('/api/projects/sample-project/help-wanted')) {
        return Promise.resolve(new Response(JSON.stringify(mockPaginated([])), { status: 200, headers: { 'content-type': 'application/json' } }));
      }
      if (input.startsWith('/api/projects/sample-project')) {
        return Promise.resolve(
          new Response(JSON.stringify(mockOk(PROJECT)), { status: 200, headers: { 'content-type': 'application/json' } }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    }) as typeof fetch);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders the "Projects › <title>" breadcrumb trail from app-shell.md', async () => {
    renderScreen(
      <AuthProvider>
        <Routes>
          <Route path="/projects/:slug" element={<ProjectDetail />} />
        </Routes>
      </AuthProvider>,
      { initialEntries: ['/projects/sample-project'] },
    );

    const trail = await screen.findByRole('navigation', { name: 'Breadcrumb' });
    expect(within(trail).getByRole('link', { name: 'Projects' })).toHaveAttribute(
      'href',
      '/projects',
    );
    // The last crumb is the current page, so it is text, not a link.
    expect(within(trail).getByText('Sample Project')).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(
      within(trail).queryByRole('link', { name: 'Sample Project' }),
    ).not.toBeInTheDocument();
  });

  it('renders the title, overview, and Sign-in CTA for anonymous', async () => {
    renderScreen(
      <AuthProvider>
        <Routes>
          <Route path="/projects/:slug" element={<ProjectDetail />} />
        </Routes>
      </AuthProvider>,
      { initialEntries: ['/projects/sample-project'] },
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Sample Project', level: 1 })).toBeInTheDocument();
    });

    // overviewHtml renders via MarkdownView (server-rendered HTML)
    expect(screen.getByRole('heading', { name: 'Hello' })).toBeInTheDocument();

    // Anonymous → sign-in replacement
    expect(screen.getByRole('link', { name: /sign in to contribute/i })).toBeInTheDocument();

    // No edit button for anonymous
    expect(screen.queryByRole('link', { name: /^Edit Project/i })).not.toBeInTheDocument();
  });

  it('shows users-site link and chat channel link', async () => {
    renderScreen(
      <AuthProvider>
        <Routes>
          <Route path="/projects/:slug" element={<ProjectDetail />} />
        </Routes>
      </AuthProvider>,
      { initialEntries: ['/projects/sample-project'] },
    );

    await waitFor(() => {
      expect(screen.getByRole('link', { name: /users' site/i })).toBeInTheDocument();
    });
    const chatLink = screen.getByRole('link', { name: /chat channel/i });
    expect(chatLink).toHaveAttribute('href', '/chat?channel=sample');
  });

  it('renders the Share to Slack button alongside Copy link', async () => {
    renderScreen(
      <AuthProvider>
        <Routes>
          <Route path="/projects/:slug" element={<ProjectDetail />} />
        </Routes>
      </AuthProvider>,
      { initialEntries: ['/projects/sample-project'] },
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^copy link$/i })).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /share to slack/i })).toBeInTheDocument();
  });

  it('renders "What does this stage mean?" link', async () => {
    renderScreen(
      <AuthProvider>
        <Routes>
          <Route path="/projects/:slug" element={<ProjectDetail />} />
        </Routes>
      </AuthProvider>,
      { initialEntries: ['/projects/sample-project'] },
    );

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /what does this stage mean\?/i }),
      ).toBeInTheDocument();
    });
  });

  it('does not render Edit on GitHub when developersUrl is absent', async () => {
    renderScreen(
      <AuthProvider>
        <Routes>
          <Route path="/projects/:slug" element={<ProjectDetail />} />
        </Routes>
      </AuthProvider>,
      { initialEntries: ['/projects/sample-project'] },
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Sample Project', level: 1 })).toBeInTheDocument();
    });
    expect(screen.queryByRole('link', { name: /edit on github/i })).not.toBeInTheDocument();
  });

  it('renders Edit on GitHub when developersUrl is a github.com URL', async () => {
    // Override the fetch mock for this case to add a github developersUrl.
    vi.spyOn(globalThis, 'fetch').mockImplementation(((input: string) => {
      if (input.startsWith('/api/auth/me')) return Promise.resolve(new Response(null, { status: 404 }));
      if (input.includes('/api/projects/sample-project/updates')) {
        return Promise.resolve(new Response(JSON.stringify(mockPaginated([])), { status: 200, headers: { 'content-type': 'application/json' } }));
      }
      if (input.includes('/api/projects/sample-project/buzz')) {
        return Promise.resolve(new Response(JSON.stringify(mockPaginated([])), { status: 200, headers: { 'content-type': 'application/json' } }));
      }
      if (input.includes('/api/projects/sample-project/help-wanted')) {
        return Promise.resolve(new Response(JSON.stringify(mockPaginated([])), { status: 200, headers: { 'content-type': 'application/json' } }));
      }
      if (input.startsWith('/api/projects/sample-project')) {
        const projectWithGithub = {
          ...PROJECT,
          links: { ...PROJECT.links, developersUrl: 'https://github.com/codeforphilly/sample-project' },
        };
        return Promise.resolve(
          new Response(JSON.stringify(mockOk(projectWithGithub)), { status: 200, headers: { 'content-type': 'application/json' } }),
        );
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    }) as typeof fetch);

    renderScreen(
      <AuthProvider>
        <Routes>
          <Route path="/projects/:slug" element={<ProjectDetail />} />
        </Routes>
      </AuthProvider>,
      { initialEntries: ['/projects/sample-project'] },
    );

    await waitFor(() => {
      expect(screen.getByRole('link', { name: /edit on github/i })).toBeInTheDocument();
    });
    expect(screen.getByRole('link', { name: /edit on github/i })).toHaveAttribute(
      'href',
      'https://github.com/codeforphilly/sample-project',
    );
  });

  // #113 — Join / Leave membership UI
  function mockSignedIn(project: typeof PROJECT, accountLevel = 'user'): void {
    vi.spyOn(globalThis, 'fetch').mockImplementation(((input: string) => {
      if (input.startsWith('/api/auth/me')) {
        return Promise.resolve(
          new Response(
            JSON.stringify(
              mockOk({
                person: { id: 'u1', slug: 'me', fullName: 'Me Person', accountLevel, avatarUrl: null },
                accountLevel,
              }),
            ),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
        );
      }
      if (
        input.includes('/api/projects/sample-project/updates') ||
        input.includes('/api/projects/sample-project/buzz') ||
        input.includes('/api/projects/sample-project/help-wanted')
      ) {
        return Promise.resolve(new Response(JSON.stringify(mockPaginated([])), { status: 200, headers: { 'content-type': 'application/json' } }));
      }
      if (input.startsWith('/api/projects/sample-project')) {
        return Promise.resolve(new Response(JSON.stringify(mockOk(project)), { status: 200, headers: { 'content-type': 'application/json' } }));
      }
      return Promise.resolve(new Response(null, { status: 404 }));
    }) as typeof fetch);
  }

  function renderDetail(): void {
    renderScreen(
      <AuthProvider>
        <Routes>
          <Route path="/projects/:slug" element={<ProjectDetail />} />
        </Routes>
      </AuthProvider>,
      { initialEntries: ['/projects/sample-project'] },
    );
  }

  it('has no Join button for a signed-in non-member: joining is by application or an admin', async () => {
    mockSignedIn(PROJECT); // memberships: [], viewer: null
    renderDetail();
    await screen.findByRole('heading', { name: 'Sample Project', level: 1 });
    expect(screen.queryByRole('button', { name: /join/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/you're a member/i)).not.toBeInTheDocument();
  });

  it('shows the member row with Leave for a member, and marks admins', async () => {
    const asMember = {
      ...PROJECT,
      memberships: [
        { id: 'm0', projectSlug: 'sample-project', role: 'Founder', isAdmin: true, via: null, joinedAt: '2026-01-01T00:00:00Z', person: { slug: 'boss', fullName: 'Boss Person', avatarUrl: null } },
        { id: 'm1', projectSlug: 'sample-project', role: 'contributor', isAdmin: false, via: null, joinedAt: '2026-02-01T00:00:00Z', person: { slug: 'me', fullName: 'Me Person', avatarUrl: null } },
      ],
      viewer: { state: 'member', isAdmin: false, muted: false, application: null, reapplyAfter: null },
      counts: { ...PROJECT.counts, members: 2 },
    } as unknown as typeof PROJECT;
    mockSignedIn(asMember);
    renderDetail();
    expect(await screen.findByText(/you're a member/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /membership options/i })).toBeInTheDocument();
    expect(screen.getByTitle('Boss Person · Founder · Admin')).toBeInTheDocument();
  });

  it('offers Follow to a signed-in person with no record, and shows the follower count', async () => {
    mockSignedIn({
      ...PROJECT,
      followerCount: 4,
      permissions: { ...PROJECT.permissions, canFollow: true },
    } as unknown as typeof PROJECT);
    renderDetail();
    expect(await screen.findByRole('button', { name: 'Follow' })).toBeInTheDocument();
    expect(screen.getByText('4 following')).toBeInTheDocument();
  });

  it('shows "Following ✓" with Mute / Unfollow to a follower', async () => {
    mockSignedIn({
      ...PROJECT,
      followerCount: 1,
      viewer: { state: 'follower', isAdmin: false, muted: false, application: null, reapplyAfter: null },
    } as unknown as typeof PROJECT);
    renderDetail();
    const button = await screen.findByRole('button', { name: /following ✓/i });
    await userEvent.click(button);
    expect(await screen.findByRole('menuitem', { name: 'Mute emails' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Unfollow' })).toBeInTheDocument();
  });

  it('gives a member Mute emails beside Leave project', async () => {
    mockSignedIn({
      ...PROJECT,
      viewer: { state: 'member', isAdmin: false, muted: true, application: null, reapplyAfter: null },
    } as unknown as typeof PROJECT);
    renderDetail();
    await userEvent.click(await screen.findByRole('button', { name: /membership options/i }));
    expect(await screen.findByRole('menuitem', { name: 'Unmute emails' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Leave project' })).toBeInTheDocument();
  });

  it('offers Apply to join, which opens the form with the open needs and the visibility note', async () => {
    mockSignedIn({
      ...PROJECT,
      openHelpWantedRoles: [{ id: 'r1', title: 'Frontend dev', commitmentHoursPerWeek: 4, status: 'open', tags: { topic: [], tech: [] } }],
      permissions: { ...PROJECT.permissions, canFollow: true, canApply: true },
    } as unknown as typeof PROJECT);
    renderDetail();
    await userEvent.click(await screen.findByRole('button', { name: 'Apply to join' }));
    expect(await screen.findByRole('checkbox', { name: 'Frontend dev' })).toBeInTheDocument();
    expect(screen.getByText(/this project's admins and site staff see your application/i)).toBeInTheDocument();
    // No need ticked and no offer: nothing to send yet.
    expect(screen.getByRole('button', { name: 'Send application' })).toBeDisabled();
  });

  it('shows the no-active-admin message, linking /chat, in place of Apply; Follow stays', async () => {
    mockSignedIn({
      ...PROJECT,
      hasActiveAdmin: false,
      permissions: { ...PROJECT.permissions, canFollow: true, canApply: false },
    } as unknown as typeof PROJECT);
    renderDetail();
    expect(await screen.findByText(/doesn't have an active admin right now/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /talk to the organizers/i })).toHaveAttribute('href', '/chat');
    expect(screen.getByRole('button', { name: 'Follow' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Apply to join' })).not.toBeInTheDocument();
  });

  it('tells a follower in the re-apply wait when they can apply again', async () => {
    mockSignedIn({
      ...PROJECT,
      viewer: { state: 'follower', isAdmin: false, muted: false, application: null, reapplyAfter: '2026-12-20T00:00:00.000Z' },
    } as unknown as typeof PROJECT);
    renderDetail();
    expect(await screen.findByText(/you can apply again on/i)).toBeInTheDocument();
  });

  it('shows an applicant their sent application, with View and Close my application', async () => {
    mockSignedIn({
      ...PROJECT,
      viewer: {
        state: 'applicant', isAdmin: false, muted: false, reapplyAfter: null,
        application: { status: 'open', roles: [{ id: 'r1', title: 'Frontend dev', status: 'open' }], offer: 'I can help\nwith maps', submittedAt: '2026-11-01T00:00:00Z', visibleAt: '2026-11-01T00:00:00Z', decidedAt: null, decidedVia: null, closedBy: null, closedAt: null },
      },
    } as unknown as typeof PROJECT);
    renderDetail();
    expect(await screen.findByText(/application sent ✓/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'View' }));
    expect(screen.getByText(/Frontend dev/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close my application' })).toBeInTheDocument();
  });

  it('asks a signed-out visitor to sign in to follow or apply', async () => {
    renderDetail();
    expect(await screen.findByRole('link', { name: /sign in to follow or apply/i })).toHaveAttribute(
      'href',
      '/login?return=%2Fprojects%2Fsample-project',
    );
  });

  it('shows the soft-delete banner + Restore for staff viewing a deleted project', async () => {
    const deleted = { ...PROJECT, deletedAt: '2026-06-01T00:00:00Z' } as unknown as typeof PROJECT;
    mockSignedIn(deleted, 'staff');
    renderDetail();
    await waitFor(() => {
      expect(screen.getByText(/this project is deleted/i)).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /restore/i })).toBeInTheDocument();
  });

  it('does not show the soft-delete banner for an active project', async () => {
    mockSignedIn({ ...PROJECT, deletedAt: null } as unknown as typeof PROJECT, 'staff');
    renderDetail();
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Sample Project', level: 1 })).toBeInTheDocument();
    });
    expect(screen.queryByText(/this project is deleted/i)).not.toBeInTheDocument();
  });

  it('shows the "More" actions dropdown for users with management permissions', async () => {
    const asAdmin = {
      ...PROJECT,
      permissions: { ...PROJECT.permissions, canManageMembers: true, canPostUpdate: true, canDelete: true },
    } as unknown as typeof PROJECT;
    mockSignedIn(asAdmin, 'administrator');
    renderDetail();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /more/i })).toBeInTheDocument();
    });
  });

  it('shows no "More" dropdown for anonymous viewers', async () => {
    // default beforeEach mock is anonymous with no permissions
    renderScreen(
      <AuthProvider>
        <Routes>
          <Route path="/projects/:slug" element={<ProjectDetail />} />
        </Routes>
      </AuthProvider>,
      { initialEntries: ['/projects/sample-project'] },
    );
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Sample Project', level: 1 })).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: /more/i })).not.toBeInTheDocument();
  });
});
