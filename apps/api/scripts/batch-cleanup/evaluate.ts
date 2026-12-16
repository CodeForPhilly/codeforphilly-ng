/**
 * Stage 1 of the historical member cleanup — specs/behaviors/historical-member-cleanup.md.
 *
 * Classifies every person in an in-memory state built by the site's own
 * loader, using the site's own rules for what is a person's: votes on one
 * account (services/votes.ts), created and shared projects
 * (services/project-purge.ts), and the purge cascade itself
 * (services/person-purge.ts), which runs here against a recording
 * transaction that writes nothing.
 */
import type {
  BlogPost,
  HelpWantedInterestExpression,
  HelpWantedRole,
  Person,
  PersonEvaluation,
  Project,
  ProjectBuzz,
  ProjectUpdate,
} from '@cfp/shared/schemas';

import { isAgentAccount } from '../../src/auth/agent-grant.js';
import { purgePeople } from '../../src/services/person-purge.js';
import { isTouchedByOthers, projectsCreatedBy, purgeableProjects } from '../../src/services/project-purge.js';
import { spamPurgeDueAt } from '../../src/services/spam-purge.js';
import { agentVotesOnAccount, humanVotesOnAccount, newestVote } from '../../src/services/votes.js';
import { projectBySlug, type InMemoryState } from '../../src/store/memory/state.js';
import { StateApply } from '../../src/store/state-apply.js';
import type { DualStoreTx } from '../../src/store/store.js';
import {
  bioReviewFlags,
  bioSignals,
  buzzSignal,
  keywordLinkSignal,
  nameTokens,
  type SignalHit,
} from './signals.js';

/** Footprint the operator's definition does not name; each counts as a contribution unless decided otherwise. */
export const SILENT_CATEGORIES = ['rsvp', 'blog-post', 'help-wanted-interest', 'help-wanted-role', 'tags', 'avatar'] as const;
export type SilentCategory = (typeof SILENT_CATEGORIES)[number];

export type CleanupClass = 'protected' | 'spam-content' | 'contributed' | 'empty';
export type Disposition = 'remove-and-block' | 'remove' | 'review' | 'awaiting-mailbox' | 'keep';
export type Origin = 'imported' | 'signed-up';

/** A record a signal fired on: its data-repo path and field, and what the rule saw. */
export interface Evidence {
  readonly signal: string;
  readonly path: string;
  readonly field?: string;
  readonly terms: readonly string[];
  readonly hosts: readonly string[];
}

/** What a purge would delete, from the site's own cascade run against a recording transaction. */
export interface Cascade {
  readonly counts: Readonly<Record<string, number>>;
  readonly paths: readonly string[];
  readonly projects: readonly string[];
  readonly privateData: boolean;
}

export interface CandidateRow {
  readonly personId: string;
  readonly slug: string;
  readonly class: CleanupClass;
  readonly disposition: Disposition;
  readonly needsReview: boolean;
  readonly reasons: readonly string[];
  readonly flags: readonly string[];
  readonly evidence: readonly Evidence[];
  readonly cascade: Cascade;
  readonly origin: Origin;
  readonly createdAt: string;
  readonly deletedAt: string | null;
  readonly deadMailbox: boolean;
  /** Contribution kinds found (operator's and silent), before any were set aside. */
  readonly contributions: readonly string[];
}

/** `sheet/<rendered path>.toml` for a record, as gitsheets lays it out. */
export type PathFor = (sheet: string, record: object) => Promise<string>;

export interface EvaluateOptions {
  /** Ids on the dead-mailbox list, or null when no list was given. */
  readonly deadMailbox: ReadonlySet<string> | null;
  /** Silent categories the operator has decided are not contributions. */
  readonly notContributions?: ReadonlySet<SilentCategory>;
  readonly now?: Date;
  readonly pathFor: PathFor;
}

export interface EvaluationResult {
  readonly rows: CandidateRow[];
  /** One cascade over every removal candidate together, as stage 3 would run it. */
  readonly batchCascade: Cascade;
  readonly removalCandidates: number;
  /** Dead-mailbox ids that match no person. */
  readonly deadMailboxUnknown: number;
  readonly deadMailboxListed: number;
}

// ---------------------------------------------------------------------------
// The recording transaction
// ---------------------------------------------------------------------------

/**
 * A DualStoreTx whose deletes are recorded and whose every other method
 * throws: the purge cascade runs against it to say what it would delete,
 * and nothing can be written through it.
 */
function recordingTx(pathFor: PathFor): { tx: DualStoreTx; deleted: Array<{ sheet: string; path: string }>; privateIds: string[] } {
  const deleted: Array<{ sheet: string; path: string }> = [];
  const privateIds: string[] = [];
  const refuse = (what: string) => (): never => {
    throw new Error(`batch-cleanup: the recording transaction refuses ${what}`);
  };
  const sheets = new Map<string, object>();
  const publicTx = new Proxy(
    {},
    {
      get(_t, sheet) {
        if (typeof sheet !== 'string') return undefined;
        let s = sheets.get(sheet);
        if (!s) {
          s = {
            delete: async (record: object) => {
              deleted.push({ sheet, path: await pathFor(sheet, record) });
            },
            upsert: refuse(`${sheet}.upsert`),
            patch: refuse(`${sheet}.patch`),
          };
          sheets.set(sheet, s);
        }
        return s;
      },
    },
  );
  const privateTx = new Proxy(
    {},
    {
      get(_t, method) {
        if (method === 'deletePersonData') return (id: string) => privateIds.push(id);
        return refuse(`private.${String(method)}`);
      },
    },
  );
  return { tx: { public: publicTx, private: privateTx } as unknown as DualStoreTx, deleted, privateIds };
}

/** What `purgePeople(people)` would delete — the site's cascade, recorded, nothing written. */
export async function cascadeOf(state: InMemoryState, people: readonly Person[], pathFor: PathFor): Promise<Cascade> {
  const { tx, deleted, privateIds } = recordingTx(pathFor);
  // The StateApply is never applied, so the in-memory state is untouched.
  await purgePeople(tx, state, new StateApply(), people);
  const counts: Record<string, number> = {};
  for (const d of deleted) counts[d.sheet] = (counts[d.sheet] ?? 0) + 1;
  return {
    counts,
    paths: deleted.map((d) => d.path).sort(),
    projects: purgeableProjects(state, people).map((p) => p.slug).sort(),
    privateData: privateIds.length > 0,
  };
}

// ---------------------------------------------------------------------------
// Per-person evaluation
// ---------------------------------------------------------------------------

function groupBy<T>(items: Iterable<T>, key: (t: T) => string | null | undefined): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    if (!k) continue;
    const list = out.get(k);
    if (list) list.push(item);
    else out.set(k, [item]);
  }
  return out;
}

interface Indexes {
  readonly updatesByAuthor: Map<string, ProjectUpdate[]>;
  readonly buzzByPoster: Map<string, ProjectBuzz[]>;
  readonly blogByAuthor: Map<string, BlogPost[]>;
  readonly interestByPerson: Map<string, HelpWantedInterestExpression[]>;
  readonly rolesByPoster: Map<string, HelpWantedRole[]>;
  readonly maintainedById: Map<string, Project[]>;
}

function buildIndexes(state: InMemoryState): Indexes {
  return {
    updatesByAuthor: groupBy(state.projectUpdates.values(), (u) => u.authorId),
    buzzByPoster: groupBy(state.projectBuzz.values(), (b) => b.postedById),
    blogByAuthor: groupBy(state.blogPosts.values(), (b) => b.authorId),
    interestByPerson: groupBy(state.helpWantedInterest.values(), (i) => i.personSlug),
    rolesByPoster: groupBy(state.helpWantedRoles.values(), (r) => r.postedById),
    maintainedById: groupBy(state.projects.values(), (p) => p.maintainerId),
  };
}

/**
 * Projects `person` maintains — by membership flag or as `maintainerId` —
 * that have another member: the agent purge's `shared_project` second half
 * (services/agent-purge.ts keeps the same check private to its class).
 */
function maintainedSharedProjects(state: InMemoryState, idx: Indexes, person: Person): Project[] {
  const maintained = new Map<string, Project>();
  for (const p of idx.maintainedById.get(person.id) ?? []) maintained.set(p.id, p);
  for (const mid of state.membershipsByPerson.get(person.slug) ?? []) {
    const m = state.projectMemberships.get(mid);
    const p = m?.isMaintainer ? projectBySlug(state, m.projectSlug) : undefined;
    if (p) maintained.set(p.id, p);
  }
  return [...maintained.values()].filter((p) => {
    for (const mid of state.membershipsByProject.get(p.slug) ?? []) {
      const m = state.projectMemberships.get(mid);
      if (m && m.personSlug !== person.slug) return true;
    }
    return false;
  });
}

interface Judgement {
  readonly cls: CleanupClass;
  readonly reasons: string[];
  readonly needsReview: boolean;
  readonly flags: string[];
  readonly evidence: Evidence[];
  readonly contributions: string[];
  readonly sharedCreated: Project[];
  readonly maintainedShared: Project[];
  readonly holds: string[];
}

function evidenceOf(hit: SignalHit, path: string, field?: string): Evidence {
  return { signal: hit.signal, path, ...(field ? { field } : {}), terms: hit.terms, hosts: hit.hosts };
}

async function judge(
  state: InMemoryState,
  idx: Indexes,
  person: Person,
  opts: Required<Omit<EvaluateOptions, 'deadMailbox'>>,
): Promise<Judgement> {
  const { pathFor, now } = opts;
  const reasons: string[] = [];
  const flags: string[] = [];
  const evidence: Evidence[] = [];
  const review: string[] = [];
  const contributions = new Set<string>();

  const humanVotes = humanVotesOnAccount(state, person);
  const agentVotes = agentVotesOnAccount(state, person);
  const latestHuman: PersonEvaluation | null = newestVote(humanVotes);
  const votePath = (v: PersonEvaluation) => pathFor('person-evaluations', v);

  // Protected: staff/admin, agent accounts, a legit vote on this account.
  const protectedBy: string[] = [];
  if (person.accountLevel !== 'user') protectedBy.push(`account-level:${person.accountLevel}`);
  if (isAgentAccount(state, person.slug)) protectedBy.push('agent-account');
  if (humanVotes.some((v) => v.verdict === 'legit')) protectedBy.push('human-legit-vote');
  if (agentVotes.some((v) => v.verdict === 'legit')) protectedBy.push('agent-legit-vote');
  if (humanVotes.some((v) => v.verdict === 'legit') && latestHuman?.verdict === 'spam') flags.push('human-votes-disagree');
  if (humanVotes.length === 0 && agentVotes.some((v) => v.verdict === 'spam')) flags.push('agent-spam-vote');

  const tokens = nameTokens([person.fullName, person.firstName, person.lastName, person.slug]);
  const personPath = await pathFor('people', person);

  // --- Spam signals and contributions ---
  const humanSpam = latestHuman?.verdict === 'spam' && !humanVotes.some((v) => v.verdict === 'legit');
  if (humanSpam) {
    evidence.push({ signal: 'human-spam-vote', path: await votePath(latestHuman), terms: [], hosts: [] });
  }

  const bio = (person.bio ?? '').trim();
  if (bio !== '') {
    const hits = bioSignals(bio, tokens);
    for (const h of hits) evidence.push(evidenceOf(h, personPath, 'bio'));
    // A person who looked at the profile and voted spam judged the bio too.
    if (hits.length === 0 && !humanSpam) {
      contributions.add('bio');
      review.push(...bioReviewFlags(bio, tokens));
    }
  }

  // Projects they created: the site's rule (createdById, else maintainerId).
  const created = projectsCreatedBy(state, [person]);
  const sharedCreated: Project[] = [];
  const spamProjects = new Set<string>();
  for (const project of created) {
    if (isTouchedByOthers(state, project, [person])) {
      sharedCreated.push(project);
      contributions.add('created-project');
      continue;
    }
    const text = [project.title, project.summary ?? '', project.overview ?? ''].join('\n');
    const targets = [project.usersUrl, project.developersUrl].filter((u): u is string => !!u);
    const hit = keywordLinkSignal('project-keyword-link', text, tokens, targets);
    if (hit) {
      spamProjects.add(project.slug);
      evidence.push(evidenceOf(hit, await pathFor('projects', project)));
    } else {
      contributions.add('created-project');
    }
  }

  for (const mid of state.membershipsByPerson.get(person.slug) ?? []) {
    const m = state.projectMemberships.get(mid);
    if (m && !spamProjects.has(m.projectSlug)) contributions.add('membership');
  }
  for (const u of idx.updatesByAuthor.get(person.id) ?? []) {
    const hit = keywordLinkSignal('update-keyword-link', u.body, tokens);
    if (hit) evidence.push(evidenceOf(hit, await pathFor('project-updates', u)));
    else if (!spamProjects.has(u.projectSlug)) contributions.add('update');
  }
  for (const b of idx.buzzByPoster.get(person.id) ?? []) {
    const hit = buzzSignal(b.headline, b.summary);
    if (hit) evidence.push(evidenceOf(hit, await pathFor('project-buzz', b)));
    else if (!spamProjects.has(b.projectSlug)) contributions.add('buzz');
  }

  // Silent categories.
  const silent = new Set<SilentCategory>();
  if ((state.rsvpsByPerson.get(person.slug)?.size ?? 0) > 0) silent.add('rsvp');
  if ((idx.blogByAuthor.get(person.id)?.length ?? 0) > 0) silent.add('blog-post');
  if ((idx.interestByPerson.get(person.slug)?.length ?? 0) > 0) silent.add('help-wanted-interest');
  // Roles on their own spam project go with it; roles elsewhere are theirs
  // but outside the purge cascade.
  if ((idx.rolesByPoster.get(person.id) ?? []).some((r) => !spamProjects.has(r.projectSlug))) silent.add('help-wanted-role');
  const tagIds = state.tagAssignmentsByTaggable.get(person.id) ?? new Set<string>();
  if ([...tagIds].some((id) => state.tagAssignments.get(id)?.taggableType === 'person')) silent.add('tags');
  if (person.avatarKey) silent.add('avatar');
  for (const c of silent) contributions.add(`silent:${c}`);
  const counted = [...contributions].filter(
    (c) => !c.startsWith('silent:') || !opts.notContributions.has(c.slice('silent:'.length) as SilentCategory),
  );

  // Holds.
  const maintainedShared = maintainedSharedProjects(state, idx, person);
  const holds: string[] = [];
  if (sharedCreated.length > 0) holds.push('shared-project');
  if (maintainedShared.length > 0) holds.push('maintains-shared-project');
  if (counted.length > 0) holds.push('non-spam-contribution');

  const signals = [...new Set(evidence.map((e) => e.signal))];
  let cls: CleanupClass;
  let needsReview = false;
  if (protectedBy.length > 0) {
    cls = 'protected';
    reasons.push(...protectedBy);
  } else if (signals.length > 0 && holds.length === 0) {
    cls = 'spam-content';
    reasons.push(...signals);
  } else if (signals.length > 0) {
    cls = 'contributed';
    needsReview = true;
    reasons.push(...signals.map((s) => `signal:${s}`), ...holds.map((h) => `held:${h}`), ...counted);
  } else if (counted.length > 0) {
    cls = 'contributed';
    reasons.push(...counted);
  } else {
    cls = 'empty';
    reasons.push('nothing-contributed');
  }
  if (cls === 'contributed' && review.length > 0) {
    needsReview = true;
    reasons.push(...review.map((r) => `review:${r}`));
  }
  if (cls === 'contributed' && flags.includes('agent-spam-vote')) {
    needsReview = true;
    reasons.push('review:agent-spam-vote');
  }
  if (person.deletedAt) flags.push('deactivated');
  if (spamPurgeDueAt(state, person, now)) flags.push('runtime-sweep-queued');

  return { cls, reasons, needsReview, flags, evidence, contributions: [...contributions], sharedCreated, maintainedShared, holds };
}

function dispositionOf(cls: CleanupClass, needsReview: boolean, deadMailbox: boolean, origin: Origin): Disposition {
  switch (cls) {
    case 'spam-content':
      return 'remove-and-block';
    case 'empty':
      if (!deadMailbox) return 'awaiting-mailbox';
      // The operator spoke of accounts imported from the old site; a site sign-up is a person's call.
      return origin === 'imported' ? 'remove' : 'review';
    case 'contributed':
      return needsReview ? 'review' : 'keep';
    case 'protected':
      return 'keep';
  }
}

/** Evaluate every person. Reads `state`; writes nothing anywhere. */
export async function evaluate(state: InMemoryState, opts: EvaluateOptions): Promise<EvaluationResult> {
  const full = {
    pathFor: opts.pathFor,
    now: opts.now ?? new Date(),
    notContributions: opts.notContributions ?? new Set<SilentCategory>(),
  };
  const idx = buildIndexes(state);
  const people = [...state.people.values()].sort((a, b) => a.slug.localeCompare(b.slug));

  const judged: Array<{ person: Person; j: Judgement; origin: Origin; dead: boolean }> = [];
  for (const person of people) {
    const j = await judge(state, idx, person, full);
    judged.push({
      person,
      j,
      origin: typeof person.legacyId === 'number' ? 'imported' : 'signed-up',
      dead: opts.deadMailbox?.has(person.id) ?? false,
    });
  }

  const dispositions = judged.map(({ j, dead, origin }) => dispositionOf(j.cls, j.needsReview, dead, origin));
  const candidates = judged.filter((_, i) => dispositions[i] === 'remove-and-block' || dispositions[i] === 'remove').map((x) => x.person);
  const candidateIds = new Set(candidates.map((p) => p.id));
  const candidateSlugs = new Set(candidates.map((p) => p.slug));

  const rows: CandidateRow[] = [];
  for (const [i, { person, j, origin, dead }] of judged.entries()) {
    const flags = [...j.flags];
    if (dead) flags.push('dead-mailbox');
    // A hold that would lift if the other removal candidates went in the same batch.
    const onlyProjectHolds = j.holds.length > 0 && j.holds.every((h) => h !== 'non-spam-contribution');
    if (j.cls === 'contributed' && j.needsReview && onlyProjectHolds) {
      const batch = [person, ...candidates];
      const createdLifts = j.sharedCreated.every((p) => !isTouchedByOthers(state, p, batch));
      const maintainedLifts = j.maintainedShared.every((p) =>
        [...(state.membershipsByProject.get(p.slug) ?? [])].every((mid) => {
          const s = state.projectMemberships.get(mid)?.personSlug;
          return !s || s === person.slug || candidateSlugs.has(s);
        }),
      );
      if (createdLifts && maintainedLifts) flags.push('shared-only-with-candidates');
    }
    rows.push({
      personId: person.id,
      slug: person.slug,
      class: j.cls,
      disposition: dispositions[i]!,
      needsReview: j.needsReview,
      reasons: j.reasons,
      flags,
      evidence: j.evidence,
      cascade: await cascadeOf(state, [person], opts.pathFor),
      origin,
      createdAt: person.createdAt,
      deletedAt: person.deletedAt ?? null,
      deadMailbox: dead,
      contributions: j.contributions,
    });
  }

  const known = new Set(state.people.keys());
  const listed = opts.deadMailbox ? [...opts.deadMailbox] : [];
  return {
    rows,
    batchCascade: await cascadeOf(state, candidates, opts.pathFor),
    removalCandidates: candidateIds.size,
    deadMailboxUnknown: listed.filter((id) => !known.has(id)).length,
    deadMailboxListed: listed.length,
  };
}

// ---------------------------------------------------------------------------
// Dead-mailbox list
// ---------------------------------------------------------------------------

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Parse a dead-mailbox list: one person id per line; blank lines, `#`
 * comments and anything after the first whitespace are ignored. A line with
 * `@` is refused (no email address enters the batch), and so is a first
 * column that is not a UUID.
 */
export function parseDeadMailboxList(text: string): Set<string> {
  const ids = new Set<string>();
  for (const [n, raw] of text.split(/\r?\n/).entries()) {
    if (raw.includes('@')) {
      throw new Error(`dead-mailbox list line ${n + 1}: contains '@'; the list takes person ids only, never an email address`);
    }
    const line = raw.replace(/#.*$/, '').trim();
    if (line === '') continue;
    const id = line.split(/\s+/)[0]!;
    if (!UUID_RE.test(id)) throw new Error(`dead-mailbox list line ${n + 1}: '${id}' is not a person id (UUID)`);
    ids.add(id.toLowerCase());
  }
  return ids;
}
