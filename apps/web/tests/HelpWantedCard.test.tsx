/**
 * The need card's one action per caller state
 * (specs/behaviors/help-wanted-roles.md → Display rules across screens), the
 * Details link, the admin menu, and Apply opening the form with the need ticked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderScreen, mockOk } from './test-utils.js';
import { HelpWantedCard, needAction } from '../src/components/HelpWantedCard.js';
import type { HelpWantedRoleResponse } from '../src/lib/api.js';

// Radix checkboxes measure themselves with ResizeObserver, which jsdom lacks.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const auth = vi.hoisted(() => ({ person: null as null | { slug: string } }));
vi.mock('../src/hooks/useAuth.js', () => ({ useAuth: () => ({ person: auth.person }) }));

const ROLE: HelpWantedRoleResponse = {
  id: 'r1',
  project: { slug: 'sample', title: 'Sample Project' },
  postedBy: null,
  title: 'Frontend developer',
  description: 'Help us build a React app',
  descriptionHtml: '<p>Help us build a React app</p>',
  commitmentHoursPerWeek: 4,
  status: 'open',
  detailsUrl: null,
  filledBy: [],
  filledAt: null,
  closedAt: null,
  tags: { topic: [], tech: [] },
  permissions: { canEdit: false, canApply: false, canFill: false, canClose: false },
  viewer: null,
  projectHasActiveAdmin: true,
  createdAt: '2026-05-01T00:00:00Z',
  updatedAt: '2026-05-01T00:00:00Z',
};
const as = (over: Partial<HelpWantedRoleResponse>): HelpWantedRoleResponse => ({ ...ROLE, ...over });
const PERMS = ROLE.permissions;

describe('need card', () => {
  beforeEach(() => {
    auth.person = { slug: 'me' };
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('picks one action per caller state, in the spec order', () => {
    expect(needAction(ROLE, false)).toBe('sign-in');
    expect(needAction(as({ viewer: { state: 'member', appliedForThis: false } }), true)).toBe('member');
    expect(needAction(as({ viewer: { state: 'applicant', appliedForThis: true } }), true)).toBe('applied');
    expect(needAction(as({ viewer: { state: null, appliedForThis: false }, projectHasActiveAdmin: false }), true)).toBe('not-taking');
    expect(needAction(as({ viewer: { state: 'follower', appliedForThis: false }, permissions: { ...PERMS, canApply: true } }), true)).toBe('apply');
    expect(needAction(as({ viewer: { state: 'applicant', appliedForThis: false } }), true)).toBeNull();
  });

  const cases: Array<[string, Partial<HelpWantedRoleResponse>, boolean, RegExp]> = [
    ['signed out', {}, false, /sign in to apply/i],
    ['a member', { viewer: { state: 'member', appliedForThis: false } }, true, /^member$/i],
    ['an applicant for this need', { viewer: { state: 'applicant', appliedForThis: true } }, true, /application sent ✓/i],
    ['anyone, with no active admin', { viewer: { state: null, appliedForThis: false }, projectHasActiveAdmin: false }, true, /not taking applications/i],
    ['someone who can apply', { viewer: { state: null, appliedForThis: false }, permissions: { ...PERMS, canApply: true } }, true, /^apply$/i],
  ];
  for (const [who, over, signedIn, label] of cases) {
    it(`shows the right action for ${who}`, () => {
      auth.person = signedIn ? { slug: 'me' } : null;
      renderScreen(<HelpWantedCard role={as(over)} />);
      expect(screen.getByText(label)).toBeInTheDocument();
      const others = [/sign in to apply/i, /^member$/i, /application sent ✓/i, /not taking applications/i, /^apply$/i].filter((l) => l.source !== label.source);
      for (const other of others) expect(screen.queryByText(other)).toBeNull();
    });
  }

  it('shows a Details link only when detailsUrl is set, and who filled it', () => {
    const { unmount } = renderScreen(<HelpWantedCard role={ROLE} />);
    expect(screen.queryByRole('link', { name: /details/i })).toBeNull();
    unmount();
    renderScreen(
      <HelpWantedCard
        role={as({ detailsUrl: 'https://example.org/issues', filledBy: [{ slug: 'ada', fullName: 'Ada Example', avatarUrl: null }] })}
      />,
    );
    expect(screen.getByRole('link', { name: /details/i })).toHaveAttribute('href', 'https://example.org/issues');
    expect(screen.getByText(/filled by ada example/i)).toBeInTheDocument();
  });

  it('gives admins a menu with Edit, Mark filled and Close, and nobody else one', async () => {
    const { unmount } = renderScreen(<HelpWantedCard role={ROLE} />);
    expect(screen.queryByRole('button', { name: /manage frontend developer/i })).toBeNull();
    unmount();
    renderScreen(<HelpWantedCard role={as({ permissions: { ...PERMS, canEdit: true, canFill: true, canClose: true } })} />);
    await userEvent.click(screen.getByRole('button', { name: /manage frontend developer/i }));
    expect(await screen.findByRole('menuitem', { name: 'Edit' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Mark filled' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Close' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Reopen' })).toBeNull();
  });

  it('Apply off the project page opens the apply form with this need ticked', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(((input: string) =>
      Promise.resolve(
        input.startsWith('/api/projects/sample')
          ? new Response(
              JSON.stringify(
                mockOk({
                  slug: 'sample',
                  title: 'Sample Project',
                  openHelpWantedRoles: [
                    { id: 'r1', title: 'Frontend developer', commitmentHoursPerWeek: 4, status: 'open', tags: { topic: [], tech: [] } },
                    { id: 'r2', title: 'Mapper', commitmentHoursPerWeek: null, status: 'open', tags: { topic: [], tech: [] } },
                  ],
                }),
              ),
              { status: 200, headers: { 'content-type': 'application/json' } },
            )
          : new Response(null, { status: 404 }),
      )) as typeof fetch);
    renderScreen(<HelpWantedCard role={as({ viewer: { state: null, appliedForThis: false }, permissions: { ...PERMS, canApply: true } })} />);
    await userEvent.click(screen.getByRole('button', { name: /apply: frontend developer/i }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(/apply to join sample project/i);
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Frontend developer' })).toBeChecked());
    expect(screen.getByRole('checkbox', { name: 'Mapper' })).not.toBeChecked();
  });

  it('on the project page, Apply hands the need to the page', async () => {
    const onApply = vi.fn();
    renderScreen(
      <HelpWantedCard
        role={as({ viewer: { state: null, appliedForThis: false }, permissions: { ...PERMS, canApply: true } })}
        showProjectLink={false}
        onApply={onApply}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: /apply: frontend developer/i }));
    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ id: 'r1' }));
  });
});
