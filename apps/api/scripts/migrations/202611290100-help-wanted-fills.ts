/**
 * Migration: needs are filled by several members (plans/needs-on-applications.md,
 * specs/data-model.md → HelpWantedRole).
 *
 *   help-wanted-roles  filledById → filledByIds ([filledById], or [] when absent)
 *
 * It also counts `help-wanted-interest` records on the branch, without
 * touching them: the retired sheet is dropped from the data repo by hand
 * (its config and records), and only once this count is 0 — stop and ask if
 * it is not (the plan's risk note).
 *
 * One tree write, one commit on `--branch`; a second run makes no commit.
 * Prints counts only. Like 202611290000-project-admins, run it while the
 * sheet still declares v2 (open for extension), then adopt v3.
 *
 * Usage:
 *   npm run -w apps/api script:migrate-help-wanted-fills -- \
 *     --data-repo=/path/to/codeforphilly-data.git --branch=fixture [--dry-run]
 */
import { resolve } from 'node:path';

import { HelpWantedRoleSchema } from '@cfp/shared/schemas';
import { openRepo } from 'gitsheets';

const AUTHOR = { name: 'Code for Philly API', email: 'api@users.noreply.codeforphilly.org' };

type Rec = Record<string, unknown>;

export interface MigrateFillsOptions {
  readonly dataRepo: string;
  readonly branch: string;
  readonly dryRun?: boolean;
}

export interface MigrateFillsResult {
  /** Roles rewritten (0 on a re-run). */
  readonly rolesMigrated: number;
  /** Records in the retired help-wanted-interest sheet; it may be dropped only at 0. */
  readonly interestRecords: number;
  readonly commitHash: string | null;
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

/** One role in the v3 shape. Pure; a role already migrated comes back equal. */
export function migrateRole(record: Rec): Rec {
  const next: Rec = { ...record };
  const legacy = record['filledById'];
  delete next['filledById'];
  const ids = Array.isArray(record['filledByIds']) ? (record['filledByIds'] as unknown[]).filter((v) => typeof v === 'string') : [];
  if (typeof legacy === 'string' && legacy !== '' && !ids.includes(legacy)) ids.push(legacy);
  next['filledByIds'] = ids;
  return next;
}

export async function migrateHelpWantedFills(opts: MigrateFillsOptions): Promise<MigrateFillsResult> {
  const repo = await openRepo({ gitDir: opts.dataRepo });
  const ref = `refs/heads/${opts.branch}`;
  if ((await repo.resolveRef(ref)) === null) throw new Error(`branch '${opts.branch}' not found in ${opts.dataRepo}`);

  // Count the retired sheet's records straight from the tree: the sheet may
  // already have no config, and this script never opens it for writing.
  let interestRecords = 0;
  const countUnder = async (dir: string): Promise<void> => {
    for (const entry of (await repo.listTree(ref, dir)) ?? []) {
      const path = `${dir}/${entry.name}`;
      if (entry.type === 'tree') await countUnder(path);
      else if (entry.name.endsWith('.toml')) interestRecords += 1;
    }
  };
  await countUnder('help-wanted-interest');

  let rolesMigrated = 0;
  let wrote = false;
  const result = await repo.transact(
    {
      parent: ref,
      branch: ref,
      message:
        'migrate: needs are filled by several members\n\n' +
        'help-wanted-roles: filledById becomes filledByIds\n' +
        '(codeforphilly-ng plans/needs-on-applications.md).\n',
      author: AUTHOR,
      trailers: { Action: 'migrate.help-wanted-fills' },
    },
    async (tx) => {
      const sheet = tx.sheet('help-wanted-roles') as unknown as TxSheet;
      const plan: Rec[] = [];
      const problems: string[] = [];
      for (const record of await readAll(sheet)) {
        const next = migrateRole(record);
        const parsed = HelpWantedRoleSchema.safeParse(next);
        if (!parsed.success) {
          problems.push(`help-wanted-roles/${String(record['projectSlug'])}/${String(record['id'])}: ${parsed.error.message}`);
          continue;
        }
        if (JSON.stringify(next) !== JSON.stringify(record)) plan.push(next);
      }
      if (problems.length > 0) throw new Error(`${problems.length} role(s) would not be valid; nothing written:\n${problems.join('\n')}`);
      rolesMigrated = plan.length;
      if (opts.dryRun) return;
      for (const next of plan) await sheet.upsert(next);
      wrote = plan.length > 0;
    },
  );
  return { rolesMigrated, interestRecords, commitHash: wrote ? result.commitHash : null };
}

function parseArgs(argv: readonly string[]): MigrateFillsOptions {
  const opts: Record<string, string | true> = {};
  for (const a of argv) {
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq === -1) opts[a.slice(2)] = true;
    else opts[a.slice(2, eq)] = a.slice(eq + 1);
  }
  const dataRepo =
    typeof opts['data-repo'] === 'string' && opts['data-repo'] !== '' ? opts['data-repo'] : process.env['CFP_DATA_REPO_PATH'];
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
  const r = await migrateHelpWantedFills(args);
  console.log(`  roles migrated                 ${r.rolesMigrated}`);
  console.log(`  help-wanted-interest records   ${r.interestRecords}${r.interestRecords > 0 ? '  <- stop: do not drop the sheet' : ''}`);
  if (args.dryRun) console.log('(dry run: nothing written)');
  else if (r.commitHash) console.log(`commit: ${r.commitHash} on ${args.branch}`);
  else console.log('(no changes: already migrated)');
}

const isMain = process.argv[1] !== undefined && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'));
if (isMain) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
