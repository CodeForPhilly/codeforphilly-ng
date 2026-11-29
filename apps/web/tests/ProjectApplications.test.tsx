import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Routes, Route } from 'react-router';
import { renderScreen, mockOk } from './test-utils.js';
import { ProjectApplications } from '../src/screens/ProjectApplications.js';
import { AuthProvider } from '../src/hooks/useAuth.js';

// Radix checkboxes measure themselves with ResizeObserver, which jsdom lacks.
globalThis.ResizeObserver ??= class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const ITEM = {
  person: { slug: 'pat', fullName: 'Pat Example', avatarUrl: null },
  applicant: { accountCreatedAt: '2026-10-01T00:00:00Z', hasGitHubLink: true, memberOf: [{ slug: 'other', title: 'Other Project' }] },
  state: 'applicant',
  application: {
    status: 'open',
    roles: [{ id: 'r1', title: 'Frontend dev', status: 'open' }, { id: 'r2', title: 'Old need', status: 'filled' }],
    offer: 'See https://example.org\nand **this**',
    submittedAt: '2026-11-20T00:00:00Z', visibleAt: '2026-11-20T00:00:00Z',
    decidedBy: null, decidedAt: null, decidedVia: null, closedBy: null, closedAt: null,
  },
};

function mockApi(listStatus = 200, item: unknown = ITEM) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(((input: string, init?: RequestInit) => {
    if (input.startsWith('/api/auth/me')) {
      return Promise.resolve(json(200, mockOk({ person: { id: 'u1', slug: 'ada', fullName: 'Ada', accountLevel: 'user', avatarUrl: null }, accountLevel: 'user' })));
    }
    if (input.includes('/applications/pat/')) return Promise.resolve(json(200, mockOk({})));
    if (input.includes('/api/projects/proj/applications')) {
      if (listStatus !== 200) return Promise.resolve(json(listStatus, { success: false, error: { code: 'forbidden', message: 'no' } }));
      return Promise.resolve(json(200, { success: true, data: [item], metadata: { page: 1, perPage: 20, totalItems: 1, totalPages: 1, counts: { open: 1, accepted: 0, closed: 0 } } }));
    }
    if (input.startsWith('/api/projects/proj')) return Promise.resolve(json(200, mockOk({ slug: 'proj', title: 'Proj' })));
    void init;
    return Promise.resolve(new Response(null, { status: 404 }));
  }) as typeof fetch);
}

function render() {
  renderScreen(
    <AuthProvider>
      <Routes>
        <Route path="/projects/:slug/applications" element={<ProjectApplications />} />
      </Routes>
    </AuthProvider>,
    { initialEntries: ['/projects/proj/applications'] },
  );
}

describe('ProjectApplications', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows facts, picked needs with their status, and the offer as plain text', async () => {
    mockApi();
    render();
    const links = await screen.findAllByRole('link', { name: 'Pat Example' });
    expect(links.every((l) => l.getAttribute('href') === '/members/pat')).toBe(true);
    expect(screen.getByText(/GitHub linked/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Other Project' })).toBeInTheDocument();
    expect(screen.getByText('(filled)')).toBeInTheDocument();
    // Never linked or rendered as markdown.
    expect(screen.queryByRole('link', { name: 'https://example.org' })).not.toBeInTheDocument();
    expect(screen.getByText(/\*\*this\*\*/)).toBeInTheDocument();
    expect(screen.getByText(/only this project's admins and site staff can see this page/i)).toBeInTheDocument();
    expect(screen.queryByText(/reject|declin/i)).not.toBeInTheDocument();
  });

  it('accepts with the role pre-filled from the first picked need', async () => {
    const spy = mockApi();
    render();
    await userEvent.click(await screen.findByRole('button', { name: 'Accept Pat Example' }));
    expect(screen.getByLabelText('Role')).toHaveValue('Frontend dev');
    await userEvent.click(screen.getByRole('button', { name: 'Accept' }));
    await waitFor(() => expect(spy.mock.calls.some(([u]) => String(u).endsWith('/applications/pat/accept'))).toBe(true));
  });

  it('closes with a note, telling the admin the note is not saved', async () => {
    const spy = mockApi();
    render();
    await userEvent.click(await screen.findByRole('button', { name: 'Close application from Pat Example' }));
    expect(screen.getByText(/not saved anywhere/i)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/note/i), 'Maybe next season');
    await userEvent.click(screen.getByRole('button', { name: 'Close application' }));
    await waitFor(() => {
      const call = spy.mock.calls.find(([u]) => String(u).endsWith('/applications/pat/close'));
      expect(JSON.parse(String(call![1]!.body))).toEqual({ note: 'Maybe next season' });
    });
  });

  it('a caller who is not an admin or staff sees the 403 message', async () => {
    mockApi(403);
    render();
    expect(await screen.findByText(/only this project's admins and site staff/i)).toBeInTheDocument();
  });

  it('an agent-recorded decision says "via the ops bot", naming the admin who decided', async () => {
    mockApi(200, {
      ...ITEM,
      state: 'member',
      application: {
        ...ITEM.application,
        status: 'accepted',
        decidedBy: { slug: 'ada', fullName: 'Ada Admin', avatarUrl: null },
        decidedAt: '2026-11-21T00:00:00Z',
        decidedVia: 'agent',
      },
    });
    render();
    expect(await screen.findByText(/Accepted by Ada Admin, .* via the ops bot/)).toBeInTheDocument();
  });
});
