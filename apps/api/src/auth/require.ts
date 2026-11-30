/**
 * requireAuth — typed entry point for marker-based authorization.
 *
 * Wraps the simpler route-level guard from ./guards.ts with marker
 * vocabulary from specs/behaviors/authorization.md. Used at the service
 * boundary for defense-in-depth: routes call requireAuth(request, markers)
 * first; services then call requireAuthMarker(session, marker, ctx) again
 * with full entity context (project, owned-resource, self) to decide
 * `self`, `member`, `project-admin`, `poster`/`author` cases.
 */
import { AGENT_SCOPES, type Project, type ProjectMembership } from '@cfp/shared/schemas';
import { ForbiddenError, UnauthenticatedError } from '../lib/errors.js';
import type { SessionContext } from './middleware.js';

/** A marker expression: `user`, `project-admin | staff`, `self | staff`, etc. */
export type MarkerExpression = string;

export interface AuthContext {
  /** Caller's session. */
  readonly session: SessionContext;
  /** When `self` is in the expression — the resource owner's personId or slug. */
  readonly selfId?: string;
  readonly selfSlug?: string;
  /** When `project-admin` / `member` are in the expression — the project + its memberships. */
  readonly project?: Project;
  readonly memberships?: readonly ProjectMembership[];
  /** When `poster`/`author` is in the expression — the resource owner's personId. */
  readonly ownerId?: string;
}

function isStaff(session: SessionContext): boolean {
  return session.accountLevel === 'staff' || session.accountLevel === 'administrator';
}

function isAdministrator(session: SessionContext): boolean {
  return session.accountLevel === 'administrator';
}

function isAuthenticated(session: SessionContext): boolean {
  return session.accountLevel !== 'anonymous' && session.person !== null;
}

function isSelf(session: SessionContext, ctx: AuthContext): boolean {
  if (!session.person) return false;
  if (ctx.selfId !== undefined) return session.person.id === ctx.selfId;
  if (ctx.selfSlug !== undefined) return session.person.slug === ctx.selfSlug;
  return false;
}

/** `project-admin`: a `member` record on the project with `isAdmin`. */
function isProjectAdmin(session: SessionContext, ctx: AuthContext): boolean {
  if (!session.person || !ctx.project) return false;
  return (ctx.memberships ?? []).some(
    (m) =>
      m.personSlug === session.person!.slug &&
      m.projectSlug === ctx.project!.slug &&
      m.state === 'member' &&
      m.isAdmin,
  );
}

/** `member`: a record on the project in state `member` (not a follower or applicant). */
function isMember(session: SessionContext, ctx: AuthContext): boolean {
  if (!session.person || !ctx.project) return false;
  return (ctx.memberships ?? []).some(
    (m) => m.personSlug === session.person!.slug && m.projectSlug === ctx.project!.slug && m.state === 'member',
  );
}

function isOwner(session: SessionContext, ctx: AuthContext): boolean {
  if (!session.person || ctx.ownerId === undefined) return false;
  return session.person.id === ctx.ownerId;
}

const MARKER_TOKENS = new Set([
  'public',
  'user',
  'self',
  'staff',
  'administrator',
  'member',
  'project-admin',
  'poster',
  'author',
]);

/** `agent:<scope>` — satisfied only by an agent grant carrying that scope. */
const AGENT_MARKER_PREFIX = 'agent:';
const AGENT_MARKER_SCOPES = new Set(AGENT_SCOPES as readonly string[]);

function isAgentMarker(token: string): boolean {
  return token.startsWith(AGENT_MARKER_PREFIX) && AGENT_MARKER_SCOPES.has(token.slice(AGENT_MARKER_PREFIX.length));
}

/**
 * Check a marker expression like `project-admin | staff` against the session.
 *
 * Throws `UnauthenticatedError` if any non-`public` marker is required and the
 * caller is anonymous; throws `ForbiddenError` if the caller is authenticated
 * but none of the markers match.
 *
 * A session made for an agent grant (`session.agent`) satisfies only
 * `agent:<scope>` markers for its own scopes; to every other marker it is
 * anonymous (specs/behaviors/authorization.md → Agent grants).
 */
export function requireAuth(expression: MarkerExpression, ctx: AuthContext): SessionContext {
  const tokens = expression
    .split('|')
    .map((t) => t.trim())
    .filter(Boolean);

  if (tokens.length === 0) {
    throw new Error(`requireAuth: empty marker expression`);
  }
  for (const t of tokens) {
    if (!MARKER_TOKENS.has(t) && !isAgentMarker(t)) {
      throw new Error(`requireAuth: unknown marker '${t}' in '${expression}'`);
    }
  }

  const { session } = ctx;

  if (session.agent) {
    const scopes = new Set<string>(session.agent.scopes);
    if (tokens.some((t) => isAgentMarker(t) && scopes.has(t.slice(AGENT_MARKER_PREFIX.length)))) return session;
    if (tokens.includes('public')) return session;
    throw new UnauthenticatedError('Authentication required');
  }

  if (tokens.includes('public')) return session;

  // Every remaining marker requires authentication.
  if (!isAuthenticated(session)) {
    throw new UnauthenticatedError('Authentication required');
  }

  for (const token of tokens) {
    if (token === 'user' && isAuthenticated(session)) return session;
    if (token === 'staff' && isStaff(session)) return session;
    if (token === 'administrator' && isAdministrator(session)) return session;
    if (token === 'self' && isSelf(session, ctx)) return session;
    if (token === 'project-admin' && isProjectAdmin(session, ctx)) return session;
    if (token === 'member' && isMember(session, ctx)) return session;
    if ((token === 'poster' || token === 'author') && isOwner(session, ctx)) return session;
  }

  throw new ForbiddenError('Insufficient permissions');
}

/** Convenience: throws `UnauthenticatedError` unless the caller is signed in. */
export function requireSignedIn(session: SessionContext): SessionContext {
  if (!isAuthenticated(session) || session.agent) {
    throw new UnauthenticatedError('Authentication required');
  }
  return session;
}
