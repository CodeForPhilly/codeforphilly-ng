/**
 * Migration: single maintainers → project admins on one membership record
 * (plans/membership-admins.md, specs/behaviors/project-membership.md →
 * Migration from single maintainers).
 *
 *   project-memberships  every record → state = member, via = legacy,
 *                        followedAt = joinedAt; isAdmin = isMaintainer OR the
 *                        person is the project's maintainerId; isMaintainer
 *                        removed. role and joinedAt kept.
 *   projects             maintainerId removed.
 *
 * A project whose maintainerId names a person with no membership gets no
 * membership from it; if no other admin results, it has no admin until
 * staff add one.
 *
 * One tree write, one commit on `--branch`. Re-running is a no-op (no
 * commit). It prints counts only, never names.
 *
 * Order at deploy: run this on a branch whose sheets still declare the v2
 * contracts (the rewritten records satisfy v2, which is open for extension
 * and only requires what members keep), THEN adopt the v3 contracts with
 * `gitsheets contracts adopt --sheet …`, which validates every record.
 * Adopting v3 first fails: v2-shape records lack `state` and `followedAt`.
 * Running it after adoption also works (the records it writes satisfy v3).
 *
 * Usage:
 *   npm run -w apps/api script:migrate-project-admins -- \
 *     --data-repo=/path/to/codeforphilly-data.git --branch=fixture [--dry-run]
 *
 *   --data-repo  Bare clone of the data repo. Falls back to $CFP_DATA_REPO_PATH.
 *   --branch     Branch to migrate (required). Must exist locally.
 *   --dry-run    Count and report without committing.
 */
import { resolve } from 'node:path';

import { ProjectMembershipSchema } from '@cfp/shared/schemas';
import { openRepo } from 'gitsheets';

const AUTHOR = { name: 'Code for Philly API', email: 'api@users.noreply.codeforphilly.org' };

type Rec = Record<string, unknown>;

export interface MigrateAdminsOptions {
  readonly dataRepo: string;
  readonly branch: string;
  readonly dryRun?: boolean;
}

export interface MigrateAdminsResult {
  /** Membership records rewritten (0 on a re-run). */
  readonly membershipsMigrated: number;
  /** Memberships that are admins after the run. */
  readonly admins: number;
  /** Projects rewritten to drop `maintainerId` (0 on a re-run). */
  readonly projectsMigrated: number;
  /** Live projects with no admin after the run. */
  readonly projectsWithoutAdmin: number;
  /** The migration commit, or null for a dry run or a no-op. */
  readonly commitHash: string | null;
}

export class MigrationError extends Error {
  constructor(
    message: string,
    readonly problems: readonly string[],
  ) {
    super(`${message}:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'MigrationError';
  }
}

interface TxSheet {
  query(): AsyncIterable<Rec>;
  upsert(record: Rec): Promise<unknown>;
}

async function readAll(sheet: TxSheet): Promise<Rec[]> {
  const out: Rec[] = [];
  for await (const r of sheet.query()) out.push(Object.fromEntries(Object.entries(r)));
  return out;
}

function sameRecord(a: Rec, b: Rec): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) return false;
  }
  return true;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/**
 * One membership in the v3 shape. Pure. A record already in the new shape
 * (it has a `state`) keeps its state and fields; only a leftover
 * `isMaintainer` is folded in.
 */
export function migrateMembership(record: Rec, maintainerSlugOfProject: ReadonlyMap<string, string>): Rec {
  const next: Rec = { ...record };
  const projectSlug = str(record['projectSlug']);
  const personSlug = str(record['personSlug']);
  const wasMaintainer =
    record['isMaintainer'] === true ||
    (projectSlug !== undefined && personSlug !== undefined && maintainerSlugOfProject.get(projectSlug) === personSlug);
  delete next['isMaintainer'];

  if (str(record['state']) === undefined) {
    next['state'] = 'member';
    next['via'] = 'legacy';
    next['followedAt'] = str(record['joinedAt']) ?? str(record['createdAt']);
    next['isAdmin'] = wasMaintainer || record['isAdmin'] === true;
  } else if (wasMaintainer && next['state'] === 'member') {
    next['isAdmin'] = true;
  }
  if (next['muted'] === undefined) next['muted'] = false;
  if (next['isAdmin'] === undefined) next['isAdmin'] = false;
  return next;
}

export async function migrateProjectAdmins(opts: MigrateAdminsOptions): Promise<MigrateAdminsResult> {
  const repo = await openRepo({ gitDir: opts.dataRepo });
  const ref = `refs/heads/${opts.branch}`;
  if ((await repo.resolveRef(ref)) === null) {
    throw new Error(`branch '${opts.branch}' not found in ${opts.dataRepo}`);
  }

  let membershipsMigrated = 0;
  let projectsMigrated = 0;
  let admins = 0;
  let projectsWithoutAdmin = 0;
  let wrote = false;

  const result = await repo.transact(
    {
      parent: ref,
      branch: ref,
      message:
        'migrate: single maintainers become project admins\n\n' +
        'Every project membership becomes state = member, via = legacy; a\n' +
        'membership is an admin when it was isMaintainer or its person was the\n' +
        "project's maintainerId. isMaintainer and maintainerId are removed\n" +
        '(codeforphilly-ng plans/membership-admins.md).\n',
      author: AUTHOR,
      trailers: { Action: 'migrate.project-admins' },
    },
    async (tx) => {
      const sheetOf = (name: string): TxSheet => tx.sheet(name) as unknown as TxSheet;
      const people = await readAll(sheetOf('people'));
      const projects = await readAll(sheetOf('projects'));
      const memberships = await readAll(sheetOf('project-memberships'));

      const slugByPersonId = new Map<string, string>();
      for (const p of people) {
        const id = str(p['id']);
        const slug = str(p['slug']);
        if (id && slug) slugByPersonId.set(id, slug);
      }
      const maintainerSlugOfProject = new Map<string, string>();
      for (const p of projects) {
        const slug = str(p['slug']);
        const maintainer = str(p['maintainerId']);
        const personSlug = maintainer ? slugByPersonId.get(maintainer) : undefined;
        if (slug && personSlug) maintainerSlugOfProject.set(slug, personSlug);
      }

      // Plan every rewrite; write nothing unless every result is valid.
      const problems: string[] = [];
      const plan: Array<{ sheet: string; next: Rec }> = [];
      const adminProjects = new Set<string>();
      for (const record of memberships) {
        const next = migrateMembership(record, maintainerSlugOfProject);
        const parsed = ProjectMembershipSchema.safeParse(next);
        if (!parsed.success) {
          problems.push(
            `project-memberships/${String(record['projectSlug'])}/${String(record['personSlug'])}: ` +
              parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
          );
          continue;
        }
        if (next['isAdmin'] === true) {
          admins += 1;
          adminProjects.add(String(next['projectSlug']));
        }
        if (!sameRecord(record, next)) plan.push({ sheet: 'project-memberships', next });
      }
      for (const record of projects) {
        if (!('maintainerId' in record)) continue;
        const next = { ...record };
        delete next['maintainerId'];
        plan.push({ sheet: 'projects', next });
      }
      for (const p of projects) {
        if (!p['deletedAt'] && !adminProjects.has(String(p['slug']))) projectsWithoutAdmin += 1;
      }
      if (problems.length > 0) {
        throw new MigrationError(`${problems.length} record(s) would not be valid; nothing written`, problems);
      }

      for (const { sheet, next } of plan) {
        if (sheet === 'projects') projectsMigrated += 1;
        else membershipsMigrated += 1;
        if (!opts.dryRun) await sheetOf(sheet).upsert(next);
      }
      wrote = !opts.dryRun && plan.length > 0;
    },
  );

  return {
    membershipsMigrated,
    admins,
    projectsMigrated,
    projectsWithoutAdmin,
    commitHash: wrote ? result.commitHash : null,
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv: readonly string[]): MigrateAdminsOptions {
  const opts: Record<string, string | true> = {};
  for (const a of argv) {
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq === -1) opts[a.slice(2)] = true;
    else opts[a.slice(2, eq)] = a.slice(eq + 1);
  }
  const dataRepo =
    typeof opts['data-repo'] === 'string' && opts['data-repo'] !== ''
      ? opts['data-repo']
      : process.env['CFP_DATA_REPO_PATH'];
  if (!dataRepo) {
    process.stderr.write('missing --data-repo=<path> (or set CFP_DATA_REPO_PATH)\n');
    process.exit(2);
  }
  const branch = opts['branch'];
  if (typeof branch !== 'string' || branch === '') {
    process.stderr.write('missing --branch=<name>\n');
    process.exit(2);
  }
  return { dataRepo: resolve(dataRepo), branch, dryRun: opts['dry-run'] === true };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  console.log(`[migrate] ${args.dataRepo} ${args.branch}${args.dryRun ? ' (dry run)' : ''}`);
  const r = await migrateProjectAdmins(args);
  console.log(`  memberships migrated     ${r.membershipsMigrated}`);
  console.log(`  admins                   ${r.admins}`);
  console.log(`  projects migrated        ${r.projectsMigrated}`);
  console.log(`  projects with no admin   ${r.projectsWithoutAdmin}`);
  if (args.dryRun) console.log('(dry run: nothing written)');
  else if (r.commitHash) console.log(`commit: ${r.commitHash} on ${args.branch}`);
  else console.log('(no changes: already migrated)');
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'));

if (isMain) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
