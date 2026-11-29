import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderScreen, mockOk } from './test-utils.js';
import { ManageMembersModal } from '../src/components/modals/ManageMembersModal.js';
import type { ProjectDetail } from '../src/lib/api.js';

const PROJECT = {
  slug: 'sample-project',
  title: 'Sample Project',
  memberships: [
    { id: 'm0', projectSlug: 'sample-project', role: 'Founder', isAdmin: true, via: 'created', joinedAt: '2026-01-01T00:00:00Z', person: { slug: 'me', fullName: 'Me Person', avatarUrl: null } },
    { id: 'm1', projectSlug: 'sample-project', role: null, isAdmin: false, via: 'added', joinedAt: '2026-02-01T00:00:00Z', person: { slug: 'pat', fullName: 'Pat Example', avatarUrl: null } },
  ],
} as unknown as ProjectDetail;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('ManageMembersModal', () => {
  afterEach(() => vi.restoreAllMocks());

  it('makes a member an admin', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(200, mockOk({})));
    renderScreen(<ManageMembersModal open onOpenChange={() => {}} project={PROJECT} />);
    await userEvent.click(screen.getByRole('button', { name: 'Make admin: Pat Example' }));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe('/api/projects/sample-project/members/pat');
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ isAdmin: true, confirmLastAdmin: false });
  });

  it('asks before removing the last admin, then resends with confirmLastAdmin', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json(409, { success: false, error: { code: 'last_admin', message: 'no admin left' } }))
      .mockResolvedValueOnce(json(200, mockOk({})));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderScreen(<ManageMembersModal open onOpenChange={() => {}} project={PROJECT} />);
    await userEvent.click(screen.getByRole('button', { name: 'Remove admin: Me Person' }));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/no active admin/));
    const body = JSON.parse(String((fetchSpy.mock.calls[1]![1] as RequestInit).body));
    expect(body).toEqual({ isAdmin: false, confirmLastAdmin: true });
  });

  it('sends nothing more when the last-admin warning is declined', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json(409, { success: false, error: { code: 'last_admin', message: 'no admin left' } }));
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderScreen(<ManageMembersModal open onOpenChange={() => {}} project={PROJECT} />);
    await userEvent.click(screen.getByRole('button', { name: 'Remove admin: Me Person' }));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
  });

  it('names a deactivated member, labels them and offers only Remove', () => {
    const withGone = {
      ...PROJECT,
      memberships: [
        ...PROJECT.memberships,
        { id: 'm2', projectSlug: 'sample-project', role: 'Designer', isAdmin: false, via: 'legacy', joinedAt: '2026-01-01T00:00:00Z', person: { slug: 'gus', fullName: 'Gus Gone', avatarUrl: null, deactivated: true } },
      ],
    } as unknown as ProjectDetail;
    renderScreen(<ManageMembersModal open onOpenChange={() => {}} project={withGone} />);
    expect(screen.getAllByText('Gus Gone').length).toBeGreaterThan(0);
    expect(screen.getByText('Deactivated')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove Gus Gone' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Make admin: Gus Gone' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit role for Gus Gone' })).not.toBeInTheDocument();
  });
});
