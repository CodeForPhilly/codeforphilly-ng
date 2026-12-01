/**
 * Typed API fetcher.
 *
 * Calls the read API and unwraps the standard response envelope per
 * specs/api/conventions.md. Errors throw an ApiError carrying the status,
 * code, message, and field-level error map.
 */

export interface ResponseMeta {
  readonly timestamp: string;
}

export interface PaginationMeta extends ResponseMeta {
  readonly page: number;
  readonly perPage: number;
  readonly totalItems: number;
  readonly totalPages: number;
  readonly facets?: Facets;
}

export interface Facets {
  readonly byTopic?: FacetEntry[];
  readonly byTech?: FacetEntry[];
  readonly byEvent?: FacetEntry[];
  readonly byStage?: FacetEntry[];
}

/**
 * A facet entry as returned by the projects/people/help-wanted list
 * endpoints. Two shapes share this type:
 *
 *   Tag facets — { tag: "topic.transit", title: "Transit", count: 27 }
 *   Stage facet — { stage: "prototyping", count: 41 }
 *
 * Per specs/api/projects.md (`tag` field, not `handle` or `slug` —
 * those were never on the wire; the old shape was a stale type that
 * never matched what the server actually emits).
 */
export interface FacetEntry {
  /** Tag handle in `<namespace>.<slug>` form (tag facets only). */
  readonly tag?: string;
  /** Tag display title (tag facets only). */
  readonly title?: string;
  /** Stage slug, e.g. "prototyping" (stage facet only). */
  readonly stage?: string;
  readonly count: number;
}

export interface SuccessEnvelope<T> {
  readonly success: true;
  readonly data: T;
  readonly metadata: ResponseMeta;
}

export interface PaginatedEnvelope<T> {
  readonly success: true;
  readonly data: T[];
  readonly metadata: PaginationMeta;
}

export interface ErrorEnvelope {
  readonly success: false;
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly traceId?: string;
    readonly fields?: Record<string, string>;
    readonly details?: Record<string, unknown>;
  };
  readonly metadata: ResponseMeta;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields?: Record<string, string>;
  readonly traceId?: string;
  /** `error.details`, when the API names extra facts (e.g. `reapplyAfter`). */
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    fields?: Record<string, string>,
    traceId?: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.fields = fields;
    this.traceId = traceId;
    this.details = details;
  }

  get isServerError(): boolean {
    return this.status >= 500;
  }
}

export interface PersonAvatar {
  /** null when the person is deactivated (placeholder). */
  readonly slug: string | null;
  readonly fullName: string;
  readonly avatarUrl: string | null;
  /** True when the person has deactivated their account. */
  readonly deactivated?: true;
}

export interface TagItem {
  readonly namespace: string;
  readonly slug: string;
  readonly title: string;
}

export interface ProjectListItem {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly summary: string | null;
  readonly stage: string;
  readonly overviewExcerpt: string;
  /** Members with `isAdmin`, by joinedAt. */
  readonly admins: PersonAvatar[];
  readonly memberCount: number;
  readonly members: PersonAvatar[];
  readonly links: {
    readonly usersUrl: string | null;
    readonly developersUrl: string | null;
    readonly chatChannel: string | null;
  };
  readonly openHelpWantedCount: number;
  readonly tags: TagItem[];
  readonly featuredImageUrl?: string | null;
  readonly updatedAt: string;
}

export interface ProjectMembershipResponse {
  readonly id: string;
  readonly projectSlug: string;
  readonly person: PersonAvatar;
  readonly role: string | null;
  readonly isAdmin: boolean;
  /** Shown to project admins and staff only; null for everyone else. */
  readonly via: 'created' | 'added' | 'application' | 'legacy' | null;
  readonly joinedAt: string;
}

export type MembershipState = 'follower' | 'applicant' | 'member';

/** specs/api/projects-applications.md → Application shape. */
export interface ApplicationResponse {
  readonly status: 'open' | 'accepted' | 'closed';
  readonly roles: ReadonlyArray<{ readonly id: string; readonly title: string; readonly status: string }>;
  readonly offer: string | null;
  readonly submittedAt: string;
  readonly visibleAt: string;
  readonly decidedBy?: PersonAvatar | null;
  readonly decidedAt: string | null;
  readonly decidedVia: 'site' | 'agent' | null;
  readonly closedBy: 'admin' | 'applicant' | 'site' | null;
  readonly closedAt: string | null;
}

export interface ApplicationListItem {
  readonly person: PersonAvatar;
  readonly applicant: {
    readonly accountCreatedAt: string;
    readonly hasGitHubLink: boolean;
    readonly memberOf: ReadonlyArray<{ readonly slug: string; readonly title: string }>;
  };
  readonly state: MembershipState;
  readonly application: ApplicationResponse;
}

/** The caller's own record on a project (specs/api/projects.md → Project shape). */
export interface ProjectViewer {
  readonly state: MembershipState;
  readonly isAdmin: boolean;
  readonly muted: boolean;
  readonly application: ApplicationResponse | null;
  readonly reapplyAfter: string | null;
}

export interface ProjectPermissions {
  readonly canEdit: boolean;
  readonly canManageMembers: boolean;
  readonly canReviewApplications: boolean;
  readonly canFollow: boolean;
  readonly canApply: boolean;
  readonly canPostUpdate: boolean;
  readonly canLogBuzz: boolean;
  readonly canPostHelpWanted: boolean;
  readonly canDelete: boolean;
}

export interface HelpWantedRoleSummary {
  readonly id: string;
  readonly title: string;
  readonly commitmentHoursPerWeek: number | null;
  readonly status: string;
  readonly tags: { topic: TagItem[]; tech: TagItem[] };
}

export interface ProjectDetail {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly summary: string | null;
  readonly overview: string | null;
  readonly overviewHtml: string;
  readonly stage: string;
  readonly stageProgress: number;
  /** Members only, admins first. */
  readonly memberships: ProjectMembershipResponse[];
  /** Followers and applicants, as a count only. */
  readonly followerCount: number;
  readonly hasActiveAdmin: boolean;
  readonly viewer: ProjectViewer | null;
  readonly openHelpWantedRoles: HelpWantedRoleSummary[];
  readonly tags: { topic: TagItem[]; tech: TagItem[]; event: TagItem[] };
  readonly links: {
    readonly usersUrl: string | null;
    readonly developersUrl: string | null;
    readonly chatChannel: string | null;
  };
  readonly counts: {
    readonly updates: number;
    readonly buzz: number;
    readonly members: number;
    readonly followers: number;
    /** null unless the caller is a project admin or staff. */
    readonly openApplications: number | null;
  };
  readonly permissions: ProjectPermissions;
  readonly featured: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

export interface PersonListItem {
  readonly slug: string;
  readonly fullName: string;
  readonly avatarUrl: string | null;
  readonly bioExcerpt: string;
  readonly memberOfCount: number;
  readonly adminOfCount: number;
  readonly tags: TagItem[];
  readonly createdAt: string;
}

export interface PersonMembershipSummary {
  readonly project: { readonly slug: string; readonly title: string; readonly stage: string };
  readonly role: string | null;
  readonly isAdmin: boolean;
  readonly joinedAt: string;
}

export interface ProjectUpdateSummary {
  readonly id: string;
  readonly number: number;
  readonly project: { readonly slug: string; readonly title: string };
  readonly bodyHtml: string;
  readonly createdAt: string;
}

export interface PersonPermissions {
  readonly canEdit: boolean;
  readonly canChangeAccountLevel: boolean;
  /** Self or staff: can deactivate/reactivate this account. */
  readonly canDeactivate: boolean;
  /** Admin only: can purge this person and all their content. */
  readonly canPurge: boolean;
}

export interface PersonDetail {
  readonly id: string;
  readonly slug: string;
  readonly fullName: string;
  readonly firstName: string | null;
  readonly lastName: string | null;
  readonly avatarUrl: string | null;
  readonly bio: string | null;
  readonly bioHtml: string;
  readonly accountLevel: string;
  /** Public slack handle; renders as a DM link when present. */
  readonly slackHandle: string | null;
  /** Set for self + staff callers per specs/screens/person-detail.md. */
  readonly email: string | null;
  readonly tags: { topic: TagItem[]; tech: TagItem[] };
  readonly memberships: PersonMembershipSummary[];
  readonly recentUpdates: ProjectUpdateSummary[];
  readonly permissions: PersonPermissions;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Set when the person is deactivated. Staff-only visibility. */
  readonly deletedAt: string | null;
}

export interface TagResponse {
  readonly id: string;
  readonly handle: string;
  readonly namespace: string;
  readonly slug: string;
  readonly title: string;
  readonly projectCount: number;
  readonly personCount: number;
  readonly helpWantedCount: number;
}

export interface HelpWantedPermissions {
  readonly canEdit: boolean;
  readonly canApply: boolean;
  readonly canFill: boolean;
  readonly canClose: boolean;
}

export interface HelpWantedRoleResponse {
  readonly id: string;
  readonly project: { readonly slug: string; readonly title: string };
  readonly postedBy: PersonAvatar | null;
  readonly title: string;
  readonly description: string;
  readonly descriptionHtml: string;
  readonly commitmentHoursPerWeek: number | null;
  readonly status: string;
  readonly detailsUrl: string | null;
  readonly filledBy: PersonAvatar[];
  readonly filledAt: string | null;
  readonly closedAt: string | null;
  readonly tags: { topic: TagItem[]; tech: TagItem[] };
  readonly permissions: HelpWantedPermissions;
  /** The caller's standing on the project; null when signed out. */
  readonly viewer: { readonly state: MembershipState | null; readonly appliedForThis: boolean } | null;
  readonly projectHasActiveAdmin: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface UpdatePermissions {
  readonly canEdit: boolean;
  readonly canDelete: boolean;
}

export interface ProjectUpdateResponse {
  readonly id: string;
  readonly number: number;
  readonly project: { readonly slug: string; readonly title: string };
  readonly author: PersonAvatar | null;
  readonly body: string;
  readonly bodyHtml: string;
  readonly permissions: UpdatePermissions;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BlogPostResponse {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly summary: string | null;
  readonly author: PersonAvatar | null;
  readonly postedAt: string;
  readonly editedAt: string | null;
  readonly featuredImageKey: string | null;
  readonly featuredImageUrl: string | null;
  readonly body: string;
  readonly bodyHtml: string;
  readonly tags: TagItem[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BuzzPermissions {
  readonly canEdit: boolean;
  readonly canDelete: boolean;
}

export interface ProjectBuzzResponse {
  readonly id: string;
  readonly slug: string;
  readonly project: { readonly slug: string; readonly title: string };
  readonly postedBy: PersonAvatar | null;
  readonly headline: string;
  readonly url: string;
  readonly publishedAt: string;
  readonly summary: string | null;
  readonly summaryHtml: string;
  readonly imageUrl: string | null;
  readonly permissions: BuzzPermissions;
  readonly createdAt: string;
  readonly updatedAt: string;
}

// ---------------------------------------------------------------------------
// Events — mirrors specs/api/events.md by hand.
// ---------------------------------------------------------------------------

export type EventStatus = 'draft' | 'scheduled' | 'cancelled';
export type EventRsvpPlan = 'newcomer' | 'no_project' | 'project';

export interface EventProjectRef {
  readonly slug: string;
  readonly title: string;
}

export interface EventSeriesRef {
  readonly slug: string;
  readonly title: string;
}

export interface EventAgendaItem {
  readonly startsAt: string;
  readonly endsAt: string | null;
  readonly title: string;
  readonly venueName: string | null;
  readonly venueAddress: string | null;
  readonly description: string | null;
  readonly descriptionHtml: string | null;
}

export interface EventViewerRsvp {
  readonly plan: EventRsvpPlan | null;
  readonly project: EventProjectRef | null;
  readonly createdAt: string;
}

export interface EventPermissions {
  readonly canRsvp: boolean;
  readonly canEdit: boolean;
  readonly canPublish: boolean;
  readonly canCancel: boolean;
  readonly canDelete: boolean;
}

/** The list shape: Event minus description, descriptionHtml, cancellationNote, agenda, permissions. */
export interface EventSummary {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly venueName: string | null;
  readonly venueAddress: string | null;
  readonly onlineUrl: string | null;
  readonly meetupUrl: string | null;
  readonly series: EventSeriesRef | null;
  readonly status: EventStatus;
  readonly cancelledAt: string | null;
  readonly rsvpCount: number;
  readonly viewerRsvp: EventViewerRsvp | null;
  readonly icsUrl: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** The full `Event` shape (named EventDetail to avoid the DOM `Event` global). */
export interface EventDetail extends EventSummary {
  /** Projects the viewer named on RSVPs to other events, newest first; `[]` when anonymous. */
  readonly viewerRecentProjects: ReadonlyArray<{ readonly slug: string; readonly title: string }>;
  /** The last ten distinct projects anyone named on any RSVP, newest first. */
  readonly recentProjects: ReadonlyArray<{ readonly slug: string; readonly title: string }>;
  readonly description: string | null;
  readonly descriptionHtml: string;
  readonly cancellationNote: string | null;
  readonly agenda?: EventAgendaItem[];
  readonly permissions: EventPermissions;
}

export interface EventRsvp {
  readonly person: PersonAvatar;
  readonly plan: EventRsvpPlan | null;
  readonly project: EventProjectRef | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface EventRsvpResult {
  readonly rsvp: EventRsvp;
  readonly rsvpCount: number;
  readonly confirmationDelivered: boolean | null;
}

export interface EventRsvpInput {
  plan?: EventRsvpPlan | null;
  projectSlug?: string;
}

export interface EventListParams {
  when?: 'upcoming' | 'past' | 'all';
  sort?: string;
  page?: number;
  perPage?: number;
}

export interface CreateEventInput {
  title: string;
  slug?: string;
  description?: string | null;
  startsAt: string;
  endsAt: string;
  venueName?: string | null;
  venueAddress?: string | null;
  onlineUrl?: string | null;
  meetupUrl?: string | null;
  seriesSlug?: string | null;
  agenda?: EventAgendaItemInput[];
  status?: 'draft' | 'scheduled';
}

/** An agenda row as POST/PATCH accept it (data-model.md#agenda-items). */
export interface EventAgendaItemInput {
  startsAt: string;
  endsAt?: string | null;
  title: string;
  venueName?: string | null;
  venueAddress?: string | null;
  description?: string | null;
}

/** The list shape of GET /api/event-series. */
export interface EventSeries {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly description: string | null;
  readonly descriptionHtml: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** GET /api/event-series/:slug — the series plus its events split by time. */
export interface EventSeriesDetail extends EventSeries {
  readonly upcoming: EventSummary[];
  readonly past: EventSummary[];
  readonly permissions: { readonly canEdit: boolean; readonly canDelete: boolean };
}

export interface CreateEventSeriesInput {
  title: string;
  slug?: string;
  description?: string | null;
}

export type UpdateEventSeriesInput = Partial<CreateEventSeriesInput>;

export type UpdateEventInput = Partial<Omit<CreateEventInput, 'status'>>;

function buildQuery(params: object): string {
  const usp = new URLSearchParams();
  for (const [key, val] of Object.entries(params as Record<string, unknown>)) {
    if (val === undefined || val === null || val === '') continue;
    if (Array.isArray(val)) {
      for (const v of val) {
        if (v !== undefined && v !== null && v !== '') usp.append(key, String(v));
      }
    } else {
      usp.append(key, String(val));
    }
  }
  const s = usp.toString();
  return s ? `?${s}` : '';
}

// ---------------------------------------------------------------------------
// Session refresh — specs/behaviors/authorization.md → "The SPA keeps the
// session alive". The access cookie lives 15 minutes; the refresh cookie
// 90 days. Concurrent callers share one in-flight refresh.
// ---------------------------------------------------------------------------

let refreshInFlight: Promise<boolean> | null = null;

/** Whether the server left the session hint cookie (set with the refresh cookie). */
export function hasSessionHint(): boolean {
  return typeof document !== 'undefined' && /(?:^|;\s*)cfp_has_session=1(?:;|$)/.test(document.cookie);
}

/** Mint a fresh session from the refresh cookie. Resolves true on success. */
export function refreshSession(): Promise<boolean> {
  refreshInFlight ??= fetch('/api/auth/refresh', { method: 'POST', credentials: 'include' })
    .then((res) => res.ok)
    .catch(() => false)
    .finally(() => {
      refreshInFlight = null;
    });
  return refreshInFlight;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(init?.headers as Record<string, string> | undefined ?? {}),
  };
  // Send JSON content-type when we have a string/blob-less body and no explicit override
  if (
    init?.body !== undefined &&
    init.body !== null &&
    typeof init.body === 'string' &&
    headers['Content-Type'] === undefined &&
    headers['content-type'] === undefined
  ) {
    headers['Content-Type'] = 'application/json';
  }
  const send = () => fetch(path, { credentials: 'include', ...init, headers });
  let res = await send();
  // An expired access cookie: refresh once and retry. Auth endpoints answer
  // 401 for their own reasons and are never retried.
  if (res.status === 401 && !path.startsWith('/api/auth/') && (await refreshSession())) {
    res = await send();
  }

  // 204 No Content
  if (res.status === 204) {
    return undefined as T;
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new ApiError(res.status, 'invalid_response', `Non-JSON response (${res.status})`);
  }

  if (!res.ok) {
    const err = body as ErrorEnvelope;
    const code = err?.error?.code ?? 'unknown_error';
    const message = err?.error?.message ?? `Request failed with status ${res.status}`;
    throw new ApiError(res.status, code, message, err?.error?.fields, err?.error?.traceId, err?.error?.details);
  }

  return body as T;
}

export interface ProjectListParams {
  q?: string;
  stage?: string;
  stageIn?: string;
  tag?: string[];
  admin?: string;
  memberSlug?: string;
  helpWanted?: boolean;
  featured?: boolean;
  includeDeleted?: boolean;
  sort?: string;
  page?: number;
  perPage?: number;
}

export interface PeopleListParams {
  q?: string;
  tag?: string[];
  accountLevel?: string;
  sort?: string;
  page?: number;
  perPage?: number;
}

export interface TagListParams {
  namespace?: string;
  q?: string;
  taggableType?: string;
  sort?: string;
  page?: number;
  perPage?: number;
}

export interface HelpWantedListParams {
  status?: string;
  tag?: string[];
  commitmentMax?: number;
  q?: string;
  sort?: string;
  page?: number;
  perPage?: number;
}

export interface FeedParams {
  page?: number;
  perPage?: number;
  since?: string;
  tag?: string[];
}

export interface ProjectTagsInput {
  topic?: string[];
  tech?: string[];
  event?: string[];
}

export interface PersonTagsInput {
  topic?: string[];
  tech?: string[];
}

export interface CreateProjectInput {
  title: string;
  slug?: string;
  summary?: string | null;
  overview?: string | null;
  stage?: string;
  usersUrl?: string | null;
  developersUrl?: string | null;
  chatChannel?: string | null;
  tags?: ProjectTagsInput;
  featured?: boolean;
}

export type UpdateProjectInput = Partial<CreateProjectInput>;

export interface UpdatePersonInput {
  fullName?: string;
  firstName?: string | null;
  lastName?: string | null;
  bio?: string | null;
  slug?: string;
  email?: string;
  slackHandle?: string | null;
  tags?: PersonTagsInput;
}

export interface CreateUpdateInput {
  body: string;
}

export interface CreateBuzzInput {
  headline: string;
  url: string;
  publishedAt: string;
  summary?: string | null;
}

export interface CreateHelpWantedInput {
  title: string;
  description: string;
  commitmentHoursPerWeek?: number | null;
  /** An https link with more about the need (an issue list, a doc). */
  detailsUrl?: string | null;
  tags?: { tech?: string[]; topic?: string[] };
}

export type UpdateHelpWantedInput = Partial<CreateHelpWantedInput>;

export interface AddMemberInput {
  personSlug: string;
  role?: string | null;
  isAdmin?: boolean;
}

export interface UpdateMembershipInput {
  role?: string | null;
  isAdmin?: boolean;
  confirmLastAdmin?: boolean;
}

export interface LeaveProjectInput {
  alsoUnfollow?: boolean;
  confirmLastAdmin?: boolean;
}

export interface SessionListItem {
  jti: string;
  userAgent: string;
  ipAddress: string;
  issuedAt: string;
  expiresAt: string;
  current: boolean;
}

export interface NewsletterState {
  optedIn: boolean;
  optedInAt: string | null;
  optedOutAt: string | null;
}

export interface NewsletterResponse {
  personId: string;
  newsletter: NewsletterState | null;
}

export interface AccountClaimCandidate {
  readonly personId: string;
  readonly slug: string;
  readonly fullName: string;
  readonly memberOfCount: number;
  readonly lastActiveAt: string;
  readonly matchedVia: ReadonlyArray<'email' | 'username'>;
  readonly matchedEmail: string | null;
}

export interface AccountClaimCandidatesPayload {
  readonly ghLogin: string;
  readonly ghName: string | null;
  readonly candidates: AccountClaimCandidate[];
}

export interface AccountClaimSessionResult {
  readonly person: PersonDetail;
  readonly accountLevel: 'user' | 'staff' | 'administrator';
}

/**
 * The react-query key for the staff claim queue, shared by the queue screen
 * and the account menu's pending count so a decision updates both.
 */
export const CLAIM_QUEUE_KEY = ['staff-account-claim-queue'] as const;

/** GET /api/staff/account-claim/queue — specs/api/account-claim.md → staff queue. */
export interface AccountClaimQueueItem {
  readonly requestId: string;
  readonly type: 'pre-onboarding' | 'post-onboarding-merge';
  /** The text the requester typed. */
  readonly claimedSlug: string;
  readonly claimedPersonId: string | null;
  /** The member approve would act on, as it stands now; null when none (approve refuses). */
  readonly claimedPerson: {
    readonly slug: string;
    readonly fullName: string;
    readonly createdAt: string;
    readonly imported: boolean;
    readonly githubLogin: string | null;
    readonly memberOfCount: number;
    readonly isAgent: boolean;
  } | null;
  readonly requesterGithubLogin: string;
  readonly requesterPersonId: string | null;
  /** For a merge: the account approve merges away. */
  readonly requesterPerson: { readonly slug: string; readonly fullName: string; readonly createdAt: string } | null;
  readonly evidence: string;
  readonly submittedAt: string;
}

export interface AccountClaimDecision {
  readonly requestId: string;
  readonly status: 'open' | 'approved' | 'denied';
  readonly person?: PersonDetail | null;
}

export interface CreateTagInput {
  namespace: 'topic' | 'tech' | 'event';
  slug: string;
  title: string;
}

export interface UpdateTagInput {
  title?: string;
  mergeInto?: string;
}

// --- Moderation (specs/api/moderation.md) ---------------------------------

export type VoteVerdict = 'spam' | 'legit';

export interface VoteView {
  /** A staff member's vote (`human`) or an AI agent's (`agent`). */
  readonly kind?: 'human' | 'agent' | 'machine';
  readonly verdict: 'spam' | 'legit' | 'uncertain';
  readonly reasoning: string | null;
  readonly flags?: string[];
  readonly voter: { readonly slug: string; readonly fullName: string };
  readonly evaluatedAt: string;
}

/** The newest agent vote on a member no human has voted on. */
export interface StagedVoteView {
  readonly verdict: 'spam' | 'legit' | 'uncertain';
  readonly agent: { readonly slug: string; readonly fullName: string };
  readonly reasoning: string | null;
  readonly flags: string[];
  readonly evaluatedAt: string;
  /** False once the agent holds no active grant: it no longer purges anyone. */
  readonly counts: boolean;
}

export type MemberOrigin = 'imported' | 'signed-up';

export interface MemberGitHub {
  readonly login: string | null;
  readonly accountCreatedAt: string | null;
  readonly publicRepos: number | null;
  readonly followers: number | null;
  readonly status: 'ok' | 'gone' | 'unknown';
  readonly checkedAt: string | null;
}

export interface MemberRow {
  readonly id: string;
  readonly slug: string;
  readonly fullName: string;
  readonly avatarUrl: string | null;
  readonly createdAt: string;
  readonly deletedAt: string | null;
  readonly origin: MemberOrigin;
  readonly email: string | null;
  readonly emailDomain?: string | null;
  readonly hasGitHubLink: boolean;
  readonly github: MemberGitHub | null;
  readonly lastLoginAt: string | null;
  readonly signInCount: number;
  readonly lastSlackSsoAt: string | null;
  readonly emailBounce: { readonly type: string; readonly bouncedAt: string } | null;
  readonly bioExcerpt: string;
  readonly footprint: {
    readonly memberships: number;
    readonly follows: number;
    readonly applications: number;
    readonly updates: number;
    readonly buzz: number;
    readonly blogPosts: number;
    readonly tags: number;
    /** Event RSVPs on record, past and upcoming events alike. */
    readonly rsvps: number;
  };
  readonly latestVote: VoteView | null;
  readonly stagedVote?: StagedVoteView | null;
  /** An agent account: nobody votes on it. */
  readonly isAgent?: boolean;
  /** When the scheduled spam purge will take this member, or null. */
  readonly purgeAfter: string | null;
  readonly signals: string[];
  readonly attention: number;
}

export interface MemberListParams {
  q?: string;
  vote?: 'none' | 'staged' | VoteVerdict;
  origin?: MemberOrigin;
  joinedAfter?: string;
  joinedBefore?: string;
  includeDeactivated?: boolean;
  sort?: string;
  page?: number;
  perPage?: number;
}

interface ProjectRef {
  readonly slug: string;
  readonly title: string;
}

export interface MemberFootprint {
  readonly memberships: Array<{ project: ProjectRef; role: string | null; isAdmin: boolean; via: string | null; joinedAt: string }>;
  readonly follows: Array<{ project: ProjectRef; followedAt: string }>;
  readonly applications: Array<{ project: ProjectRef; status: string; submittedAt: string; closedBy: string | null }>;
  readonly updates: Array<{ project: ProjectRef; number: number; title: string; postedAt: string }>;
  readonly buzz: Array<{ project: ProjectRef; slug: string; title: string; postedAt: string }>;
  readonly blogPosts: Array<{ slug: string; title: string; postedAt: string }>;
  readonly tags: Array<{ handle: string; type: string }>;
  /** Event RSVPs, newest RSVP first. */
  readonly rsvps: Array<{ event: { slug: string; title: string; startsAt: string }; createdAt: string }>;
}

export interface MemberDetail {
  readonly person: PersonDetail;
  readonly footprint: MemberFootprint;
  readonly votes: VoteView[];
  /** Votes on an earlier account under this slug: they do not count for this member. */
  readonly earlierVotes?: VoteView[];
  readonly earlierPurges?: Array<{ id: string; purgedAt: string; by: string; reason: string | null }>;
}

// --- Agents and the spam-purge log (specs/api/agents.md) -------------------

export type AgentScope =
  | 'moderation:read'
  | 'moderation:vote'
  | 'moderation:purge'
  | 'slack:link'
  | 'projects:applications:read'
  | 'projects:applications:decide'
  | 'account-claims:read';

/** POST /api/account/slack-link/code — specs/api/slack-link.md. */
export interface SlackLinkCode {
  code: string;
  expiresAt: string;
  botDmUrl: string | null;
}

export interface AgentGrantView {
  readonly id: string;
  readonly label: string;
  readonly scopes: AgentScope[];
  readonly createdAt: string;
  readonly createdBy: { readonly slug: string; readonly fullName: string };
  readonly expiresAt: string;
  readonly revokedAt: string | null;
  readonly lastUsedAt: string | null;
  readonly active: boolean;
}

export interface AgentView {
  readonly person: { readonly slug: string; readonly fullName: string; readonly deletedAt: string | null };
  readonly grants: AgentGrantView[];
  readonly stagedVotes: { readonly spam: number; readonly legit: number };
  readonly purges: { readonly last24h: number; readonly last30d: number };
}

export interface GrantInput {
  label: string;
  scopes: AgentScope[];
  expiresInDays?: number;
}

export interface SpamPurgeView {
  readonly id: string;
  readonly personSlug: string;
  readonly purgedAt: string;
  readonly by: string;
  readonly byRef: { readonly kind: 'agent' | 'human' | 'scheduled'; readonly slug: string | null; readonly fullName: string };
  readonly reason: string | null;
  readonly flags: string[];
  readonly evidence: Array<{ record: string; field?: string; path: string; url: string }>;
  readonly beforeCommit: string;
  readonly commitUrl: string;
  readonly blocksSignIn: boolean;
  readonly blocking: boolean;
  readonly unblockedAt: string | null;
  readonly unblockedBy: { readonly slug: string; readonly fullName: string } | null;
}

export interface SpamPurgeListParams {
  by?: string;
  slug?: string;
  since?: string;
  blocking?: boolean;
  page?: number;
  perPage?: number;
}

export const api = {
  preview: (source: string): Promise<SuccessEnvelope<{ html: string }>> =>
    request(`/api/_preview`, {
      method: 'POST',
      body: JSON.stringify({ source }),
    }),
  projects: {
    list: (params: ProjectListParams = {}): Promise<PaginatedEnvelope<ProjectListItem>> =>
      request(`/api/projects${buildQuery(params)}`),
    get: (slug: string): Promise<SuccessEnvelope<ProjectDetail>> =>
      request(`/api/projects/${encodeURIComponent(slug)}`),
    create: (input: CreateProjectInput): Promise<SuccessEnvelope<ProjectDetail>> =>
      request(`/api/projects`, { method: 'POST', body: JSON.stringify(input) }),
    update: (slug: string, input: UpdateProjectInput): Promise<SuccessEnvelope<ProjectDetail>> =>
      request(`/api/projects/${encodeURIComponent(slug)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    delete: (slug: string): Promise<void> =>
      request(`/api/projects/${encodeURIComponent(slug)}`, { method: 'DELETE' }),
    restore: (slug: string): Promise<SuccessEnvelope<ProjectDetail>> =>
      request(`/api/projects/${encodeURIComponent(slug)}/restore`, { method: 'POST' }),
    follow: (slug: string): Promise<unknown> =>
      request(`/api/projects/${encodeURIComponent(slug)}/follow`, { method: 'POST' }),
    unfollow: (slug: string): Promise<void> =>
      request(`/api/projects/${encodeURIComponent(slug)}/follow`, { method: 'DELETE' }),
    setMuted: (slug: string, muted: boolean): Promise<unknown> =>
      request(`/api/projects/${encodeURIComponent(slug)}/follow`, {
        method: 'PATCH',
        body: JSON.stringify({ muted }),
      }),
    apply: (slug: string, input: { roleIds: string[]; offer: string | null }): Promise<SuccessEnvelope<{ state: MembershipState; application: ApplicationResponse }>> =>
      request(`/api/projects/${encodeURIComponent(slug)}/applications`, { method: 'POST', body: JSON.stringify(input) }),
    closeMyApplication: (slug: string): Promise<unknown> =>
      request(`/api/projects/${encodeURIComponent(slug)}/applications/mine/close`, { method: 'POST' }),
    applications: (
      slug: string,
      params: { status?: string; page?: number; perPage?: number } = {},
    ): Promise<PaginatedEnvelope<ApplicationListItem> & { metadata: { counts: Record<'open' | 'accepted' | 'closed', number> } }> =>
      request(`/api/projects/${encodeURIComponent(slug)}/applications${buildQuery(params)}`),
    acceptApplication: (
      slug: string,
      personSlug: string,
      input: { role?: string | null; fillRoleIds?: string[]; isAdmin?: boolean },
    ): Promise<SuccessEnvelope<ProjectMembershipResponse>> =>
      request(`/api/projects/${encodeURIComponent(slug)}/applications/${encodeURIComponent(personSlug)}/accept`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    closeApplication: (slug: string, personSlug: string, input: { note?: string | null }): Promise<unknown> =>
      request(`/api/projects/${encodeURIComponent(slug)}/applications/${encodeURIComponent(personSlug)}/close`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    leave: (slug: string, input: LeaveProjectInput = {}): Promise<unknown> =>
      request(`/api/projects/${encodeURIComponent(slug)}/members/leave`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    updates: (slug: string, params: { page?: number; perPage?: number } = {}): Promise<PaginatedEnvelope<ProjectUpdateResponse>> =>
      request(`/api/projects/${encodeURIComponent(slug)}/updates${buildQuery(params)}`),
    postUpdate: (slug: string, input: CreateUpdateInput): Promise<SuccessEnvelope<ProjectUpdateResponse>> =>
      request(`/api/projects/${encodeURIComponent(slug)}/updates`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    buzz: (slug: string, params: { page?: number; perPage?: number } = {}): Promise<PaginatedEnvelope<ProjectBuzzResponse>> =>
      request(`/api/projects/${encodeURIComponent(slug)}/buzz${buildQuery(params)}`),
    postBuzz: (slug: string, input: CreateBuzzInput): Promise<SuccessEnvelope<ProjectBuzzResponse>> =>
      request(`/api/projects/${encodeURIComponent(slug)}/buzz`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    helpWanted: (slug: string, params: { status?: string; page?: number; perPage?: number } = {}): Promise<PaginatedEnvelope<HelpWantedRoleResponse>> =>
      request(`/api/projects/${encodeURIComponent(slug)}/help-wanted${buildQuery(params)}`),
    postHelpWanted: (slug: string, input: CreateHelpWantedInput): Promise<SuccessEnvelope<HelpWantedRoleResponse>> =>
      request(`/api/projects/${encodeURIComponent(slug)}/help-wanted`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    addMember: (slug: string, input: AddMemberInput): Promise<SuccessEnvelope<ProjectMembershipResponse>> =>
      request(`/api/projects/${encodeURIComponent(slug)}/members`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    updateMember: (slug: string, personSlug: string, input: UpdateMembershipInput): Promise<SuccessEnvelope<ProjectMembershipResponse>> =>
      request(
        `/api/projects/${encodeURIComponent(slug)}/members/${encodeURIComponent(personSlug)}`,
        { method: 'PATCH', body: JSON.stringify(input) },
      ),
    removeMember: (slug: string, personSlug: string, opts: { confirmLastAdmin?: boolean } = {}): Promise<void> =>
      request(
        `/api/projects/${encodeURIComponent(slug)}/members/${encodeURIComponent(personSlug)}${
          opts.confirmLastAdmin ? '?confirmLastAdmin=true' : ''
        }`,
        { method: 'DELETE' },
      ),
  },
  helpWantedRole: {
    update: (
      projectSlug: string,
      roleId: string,
      input: UpdateHelpWantedInput,
    ): Promise<SuccessEnvelope<HelpWantedRoleResponse>> =>
      request(
        `/api/projects/${encodeURIComponent(projectSlug)}/help-wanted/${encodeURIComponent(roleId)}`,
        { method: 'PATCH', body: JSON.stringify(input) },
      ),
    /** Members who filled it (none is allowed); keepOpen records them and leaves it open. */
    fill: (
      projectSlug: string,
      roleId: string,
      input: { filledBySlugs: string[]; keepOpen?: boolean },
    ): Promise<SuccessEnvelope<HelpWantedRoleResponse>> =>
      request(
        `/api/projects/${encodeURIComponent(projectSlug)}/help-wanted/${encodeURIComponent(roleId)}/fill`,
        { method: 'POST', body: JSON.stringify(input) },
      ),
    close: (
      projectSlug: string,
      roleId: string,
    ): Promise<SuccessEnvelope<HelpWantedRoleResponse>> =>
      request(
        `/api/projects/${encodeURIComponent(projectSlug)}/help-wanted/${encodeURIComponent(roleId)}/close`,
        { method: 'POST' },
      ),
    reopen: (
      projectSlug: string,
      roleId: string,
    ): Promise<SuccessEnvelope<HelpWantedRoleResponse>> =>
      request(
        `/api/projects/${encodeURIComponent(projectSlug)}/help-wanted/${encodeURIComponent(roleId)}/reopen`,
        { method: 'POST' },
      ),
  },
  people: {
    list: (params: PeopleListParams = {}): Promise<PaginatedEnvelope<PersonListItem>> =>
      request(`/api/people${buildQuery(params)}`),
    get: (slug: string): Promise<SuccessEnvelope<PersonDetail>> =>
      request(`/api/people/${encodeURIComponent(slug)}`),
    update: (slug: string, input: UpdatePersonInput): Promise<SuccessEnvelope<PersonDetail>> =>
      request(`/api/people/${encodeURIComponent(slug)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    setNewsletter: (slug: string, optedIn: boolean): Promise<SuccessEnvelope<NewsletterResponse>> =>
      request(`/api/people/${encodeURIComponent(slug)}/newsletter`, {
        method: 'PATCH',
        body: JSON.stringify({ optedIn }),
      }),
    deactivate: (slug: string): Promise<SuccessEnvelope<PersonDetail>> =>
      request(`/api/people/${encodeURIComponent(slug)}/deactivate`, { method: 'POST' }),
    reactivate: (slug: string): Promise<SuccessEnvelope<PersonDetail>> =>
      request(`/api/people/${encodeURIComponent(slug)}/reactivate`, { method: 'POST' }),
    purgePreview: (
      slug: string,
    ): Promise<SuccessEnvelope<{ projects: Array<{ slug: string; title: string }> }>> =>
      request(`/api/people/${encodeURIComponent(slug)}/purge-preview`),
    purge: (slug: string, opts: { spam?: boolean; reason?: string } = {}): Promise<void> =>
      request(`/api/people/${encodeURIComponent(slug)}/purge`, {
        method: 'POST',
        body: JSON.stringify(opts.spam ? { spam: true, ...(opts.reason ? { reason: opts.reason } : {}) } : {}),
      }),
  },
  tags: {
    list: (params: TagListParams = {}): Promise<PaginatedEnvelope<TagResponse>> =>
      request(`/api/tags${buildQuery(params)}`),
    get: (handle: string): Promise<SuccessEnvelope<TagResponse>> =>
      request(`/api/tags/${encodeURIComponent(handle)}`),
    create: (input: CreateTagInput): Promise<SuccessEnvelope<TagResponse>> =>
      request(`/api/tags`, { method: 'POST', body: JSON.stringify(input) }),
    update: (handle: string, input: UpdateTagInput): Promise<SuccessEnvelope<TagResponse>> =>
      request(`/api/tags/${encodeURIComponent(handle)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    delete: (handle: string): Promise<void> =>
      request(`/api/tags/${encodeURIComponent(handle)}`, { method: 'DELETE' }),
  },
  events: {
    list: (params: EventListParams = {}): Promise<PaginatedEnvelope<EventSummary>> =>
      request(`/api/events${buildQuery(params)}`),
    get: (slug: string): Promise<SuccessEnvelope<EventDetail>> =>
      request(`/api/events/${encodeURIComponent(slug)}`),
    rsvps: (slug: string, params: { page?: number; perPage?: number } = {}): Promise<SuccessEnvelope<EventRsvp[]>> =>
      request(`/api/events/${encodeURIComponent(slug)}/rsvps${buildQuery(params)}`),
    rsvp: (slug: string, input: EventRsvpInput = {}): Promise<SuccessEnvelope<EventRsvpResult>> =>
      request(`/api/events/${encodeURIComponent(slug)}/rsvp`, {
        method: 'PUT',
        body: JSON.stringify(input),
      }),
    withdrawRsvp: (slug: string): Promise<void> =>
      request(`/api/events/${encodeURIComponent(slug)}/rsvp`, { method: 'DELETE' }),
    create: (input: CreateEventInput): Promise<SuccessEnvelope<EventDetail>> =>
      request(`/api/events`, { method: 'POST', body: JSON.stringify(input) }),
    update: (slug: string, input: UpdateEventInput): Promise<SuccessEnvelope<EventDetail>> =>
      request(`/api/events/${encodeURIComponent(slug)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    publish: (slug: string): Promise<SuccessEnvelope<EventDetail>> =>
      request(`/api/events/${encodeURIComponent(slug)}/publish`, { method: 'POST' }),
    cancel: (slug: string, input: { note?: string | null } = {}): Promise<SuccessEnvelope<EventDetail>> =>
      request(`/api/events/${encodeURIComponent(slug)}/cancel`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    remove: (slug: string): Promise<void> =>
      request(`/api/events/${encodeURIComponent(slug)}`, { method: 'DELETE' }),
  },
  eventSeries: {
    list: (params: { page?: number; perPage?: number } = {}): Promise<PaginatedEnvelope<EventSeries>> =>
      request(`/api/event-series${buildQuery(params)}`),
    get: (slug: string): Promise<SuccessEnvelope<EventSeriesDetail>> =>
      request(`/api/event-series/${encodeURIComponent(slug)}`),
    create: (input: CreateEventSeriesInput): Promise<SuccessEnvelope<EventSeries>> =>
      request(`/api/event-series`, { method: 'POST', body: JSON.stringify(input) }),
    update: (slug: string, input: UpdateEventSeriesInput): Promise<SuccessEnvelope<EventSeries>> =>
      request(`/api/event-series/${encodeURIComponent(slug)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    remove: (slug: string): Promise<void> =>
      request(`/api/event-series/${encodeURIComponent(slug)}`, { method: 'DELETE' }),
  },
  helpWanted: {
    list: (params: HelpWantedListParams = {}): Promise<PaginatedEnvelope<HelpWantedRoleResponse>> =>
      request(`/api/help-wanted${buildQuery(params)}`),
  },
  projectUpdates: {
    feed: (params: FeedParams = {}): Promise<PaginatedEnvelope<ProjectUpdateResponse>> =>
      request(`/api/project-updates${buildQuery(params)}`),
  },
  projectBuzz: {
    feed: (params: FeedParams = {}): Promise<PaginatedEnvelope<ProjectBuzzResponse>> =>
      request(`/api/project-buzz${buildQuery(params)}`),
  },
  blogPosts: {
    list: (params: FeedParams = {}): Promise<PaginatedEnvelope<BlogPostResponse>> =>
      request(`/api/blog-posts${buildQuery(params)}`),
    bySlug: (slug: string): Promise<SuccessEnvelope<BlogPostResponse>> =>
      request(`/api/blog-posts/${encodeURIComponent(slug)}`),
  },
  auth: {
    /**
     * Legacy password sign-in. Returns 200 on success; throws ApiError
     * with `code: "invalid_credentials"` on any failure. Per
     * specs/api/auth.md.
     */
    login: (
      usernameOrEmail: string,
      password: string,
    ): Promise<SuccessEnvelope<{ person: PersonDetail }>> =>
      request(`/api/auth/login`, {
        method: 'POST',
        body: JSON.stringify({ usernameOrEmail, password }),
      }),
    /**
     * Request a password-reset link. Always resolves on 202 regardless
     * of whether an account matched — the server intentionally hides
     * that signal to prevent address enumeration.
     */
    passwordResetRequest: (
      usernameOrEmail: string,
    ): Promise<SuccessEnvelope<{ delivered: boolean }>> =>
      request(`/api/auth/password-reset/request`, {
        method: 'POST',
        body: JSON.stringify({ usernameOrEmail }),
      }),
    /**
     * Confirm a password reset with the token from email + a new password.
     * On success, mints a session and sets cookies (just like /login).
     * Throws ApiError with `code: "invalid_token"` if the token is
     * unknown, expired, or already used.
     */
    passwordResetConfirm: (
      token: string,
      password: string,
    ): Promise<SuccessEnvelope<{ person: PersonDetail }>> =>
      request(`/api/auth/password-reset/confirm`, {
        method: 'POST',
        body: JSON.stringify({ token, password }),
      }),
    sessions: (): Promise<SuccessEnvelope<SessionListItem[]>> => request(`/api/auth/sessions`),
    revokeSession: (jti: string): Promise<void> =>
      request(`/api/auth/sessions/${encodeURIComponent(jti)}/revoke`, { method: 'POST' }),
  },
  slackLink: {
    /** A one-time code to DM to the ops bot; any earlier one is void. */
    issueCode: (): Promise<SuccessEnvelope<SlackLinkCode>> =>
      request(`/api/account/slack-link/code`, { method: 'POST' }),
    disconnect: (): Promise<void> => request(`/api/account/slack-link`, { method: 'DELETE' }),
  },
  accountClaim: {
    candidates: (): Promise<SuccessEnvelope<AccountClaimCandidatesPayload>> =>
      request(`/api/account-claim/candidates`),
    confirm: (personId: string): Promise<SuccessEnvelope<AccountClaimSessionResult>> =>
      request(`/api/account-claim/confirm`, {
        method: 'POST',
        body: JSON.stringify({ personId }),
      }),
    decline: (): Promise<SuccessEnvelope<AccountClaimSessionResult>> =>
      request(`/api/account-claim/decline`, { method: 'POST', body: '{}' }),
    byPassword: (
      slug: string,
      password: string,
    ): Promise<SuccessEnvelope<AccountClaimSessionResult>> =>
      request(`/api/account-claim/by-password`, {
        method: 'POST',
        body: JSON.stringify({ slug, password }),
      }),
    requestStaffReview: (
      claimedSlug: string,
      evidence: string,
    ): Promise<SuccessEnvelope<{ delivered: boolean }>> =>
      request(`/api/account-claim/request-staff-review`, {
        method: 'POST',
        body: JSON.stringify({ claimedSlug, evidence }),
      }),
    legacySearch: (
      q: string,
    ): Promise<SuccessEnvelope<{ candidates: AccountClaimCandidate[] }>> =>
      request(`/api/account-claim/legacy${buildQuery({ q })}`),
    legacyRequest: (
      claimedSlug: string,
      evidence: string,
    ): Promise<SuccessEnvelope<{ delivered: boolean }>> =>
      request(`/api/account-claim/legacy/request`, {
        method: 'POST',
        body: JSON.stringify({ claimedSlug, evidence }),
      }),
  },
  admin: {
    members: (params: MemberListParams = {}): Promise<PaginatedEnvelope<MemberRow>> =>
      request(`/api/admin/members${buildQuery(params)}`),
    member: (slug: string): Promise<SuccessEnvelope<MemberDetail>> =>
      request(`/api/admin/members/${encodeURIComponent(slug)}`),
    vote: (
      slug: string,
      verdict: VoteVerdict,
      reasoning?: string,
    ): Promise<SuccessEnvelope<{ person: PersonDetail; vote: unknown; latestVote: VoteView | null }>> =>
      request(`/api/admin/members/${encodeURIComponent(slug)}/vote`, {
        method: 'POST',
        body: JSON.stringify(reasoning ? { verdict, reasoning } : { verdict }),
      }),
    agents: (): Promise<SuccessEnvelope<AgentView[]>> => request(`/api/admin/agents`),
    createAgent: (input: {
      slug: string;
      fullName: string;
      bio: string;
      grant: GrantInput;
    }): Promise<SuccessEnvelope<{ person: PersonDetail; grant: AgentGrantView; token: string }>> =>
      request(`/api/admin/agents`, { method: 'POST', body: JSON.stringify(input) }),
    mintGrant: (slug: string, input: GrantInput): Promise<SuccessEnvelope<{ grant: AgentGrantView; token: string }>> =>
      request(`/api/admin/agents/${encodeURIComponent(slug)}/grants`, { method: 'POST', body: JSON.stringify(input) }),
    /** `withdrawVotes`: the token may be compromised — also withdraw the agent's staged votes, in the same commit. */
    revokeGrant: (
      slug: string,
      id: string,
      opts: { withdrawVotes?: boolean } = {},
    ): Promise<SuccessEnvelope<{ grant: AgentGrantView; withdrawn?: number; reactivated?: number }>> =>
      request(`/api/admin/agents/${encodeURIComponent(slug)}/grants/${encodeURIComponent(id)}/revoke`, {
        method: 'POST',
        body: JSON.stringify(opts.withdrawVotes ? { withdrawVotes: true } : {}),
      }),
    withdrawVotes: (slug: string): Promise<SuccessEnvelope<{ withdrawn: number; reactivated: number }>> =>
      request(`/api/admin/agents/${encodeURIComponent(slug)}/withdraw-votes`, { method: 'POST', body: '{}' }),
    spamPurges: (params: SpamPurgeListParams = {}): Promise<PaginatedEnvelope<SpamPurgeView>> =>
      request(`/api/admin/spam-purges${buildQuery(params)}`),
    unblock: (id: string, reason?: string): Promise<SuccessEnvelope<{ purge: SpamPurgeView }>> =>
      request(`/api/admin/spam-purges/${encodeURIComponent(id)}/unblock`, {
        method: 'POST',
        body: JSON.stringify(reason ? { reason } : {}),
      }),
  },
  staffAccountClaim: {
    queue: (): Promise<SuccessEnvelope<AccountClaimQueueItem[]>> =>
      request(`/api/staff/account-claim/queue`),
    approve: (
      requestId: string,
      reason?: string,
    ): Promise<SuccessEnvelope<AccountClaimDecision>> =>
      request(`/api/staff/account-claim/${encodeURIComponent(requestId)}/approve`, {
        method: 'POST',
        body: JSON.stringify(reason ? { reason } : {}),
      }),
    deny: (
      requestId: string,
      reason?: string,
    ): Promise<SuccessEnvelope<AccountClaimDecision>> =>
      request(`/api/staff/account-claim/${encodeURIComponent(requestId)}/deny`, {
        method: 'POST',
        body: JSON.stringify(reason ? { reason } : {}),
      }),
  },
};
