/**
 * batch-cleanup-evaluate.ts — stage 1 of the one-time historical member
 * cleanup: classify every person in a checkout of the data repo and write a
 * candidate list for a person to review. Writes nothing to the data repo.
 *
 * Spec: specs/behaviors/historical-member-cleanup.md
 * Plan: plans/historical-member-cleanup.md
 *
 * Usage:
 *   npm run -w apps/api script:batch-cleanup-evaluate -- \
 *     --data-repo=/path/to/codeforphilly-data   (a checkout or a bare clone; or $CFP_DATA_REPO_PATH)
 *     [--ref=HEAD]                               (what to read; default HEAD)
 *     [--dead-mailbox=/path/to/dead-ids.txt]     (one person id per line)
 *     [--out=<dir>]                              (default: <repo>/.batch-cleanup, git-ignored)
 *     [--not-contributions=tags,avatar]          (silent categories decided not to count)
 *     [--now=<ISO time>]                         (for the vote/grant clocks; default now)
 *
 * The data repo is opened through a gitsheets store pinned at `--ref`, which
 * is read-only (a write throws). The output directory may not be inside the
 * data repo, and the run fails if the data repo's HEAD or `git status`
 * changed while it ran.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { openRepo, openStore } from 'gitsheets';

import { loadInMemoryState } from '../src/store/memory/loader.js';
import { PUBLIC_SHEET_SCHEMAS, type PublicStore } from '../src/store/public.js';
import {
  SILENT_CATEGORIES,
  evaluate,
  parseDeadMailboxList,
  type EvaluationResult,
  type PathFor,
  type SilentCategory,
} from './batch-cleanup/evaluate.js';
import { assertNoEmail, candidatesJsonl, summaryMarkdown } from './batch-cleanup/report.js';

const exec = promisify(execFile);

export const DEFAULT_OUT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../../.batch-cleanup');

export interface CliArgs {
  readonly dataRepo: string;
  readonly ref: string;
  readonly deadMailbox: string | null;
  readonly out: string;
  readonly notContributions: ReadonlySet<SilentCategory>;
  readonly now: Date;
}

export function parseArgs(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): CliArgs {
  const opts: Record<string, string | true> = {};
  for (const a of argv) {
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq === -1) opts[a.slice(2)] = true;
    else opts[a.slice(2, eq)] = a.slice(eq + 1);
  }
  const str = (k: string): string | null => (typeof opts[k] === 'string' && opts[k] !== '' ? (opts[k] as string) : null);
  const dataRepo = str('data-repo') ?? env['CFP_DATA_REPO_PATH'];
  if (!dataRepo) throw new Error('missing --data-repo=<path> (or set CFP_DATA_REPO_PATH)');
  const notContributions = new Set<SilentCategory>();
  for (const c of (str('not-contributions') ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    if (!(SILENT_CATEGORIES as readonly string[]).includes(c)) {
      throw new Error(`--not-contributions: '${c}' is not one of ${SILENT_CATEGORIES.join(', ')}`);
    }
    notContributions.add(c as SilentCategory);
  }
  const nowRaw = str('now');
  const now = nowRaw ? new Date(nowRaw) : new Date();
  if (Number.isNaN(now.getTime())) throw new Error(`--now: '${nowRaw}' is not a date`);
  return {
    dataRepo: resolve(dataRepo),
    ref: str('ref') ?? 'HEAD',
    deadMailbox: str('dead-mailbox') ? resolve(str('dead-mailbox')!) : null,
    out: resolve(str('out') ?? DEFAULT_OUT_DIR),
    notContributions,
    now,
  };
}

async function git(dir: string, ...args: string[]): Promise<string> {
  return (await exec('git', args, { cwd: dir, maxBuffer: 256 * 1024 * 1024 })).stdout;
}

/** HEAD and (for a checkout) `git status`, to prove the run left the data repo as it found it. */
async function dataRepoState(dataRepo: string, bare: boolean): Promise<{ head: string; status: string }> {
  const head = (await git(dataRepo, 'rev-parse', 'HEAD')).trim();
  const status = bare ? '' : await git(dataRepo, 'status', '--porcelain', '--untracked-files=all');
  return { head, status };
}

function isInside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** Resolve symlinks for the deepest existing ancestor, so `--out` cannot sneak into the data repo. */
async function realish(path: string): Promise<string> {
  let p = path;
  const rest: string[] = [];
  while (!existsSync(p)) {
    rest.unshift(p.slice(dirname(p).length + 1));
    p = dirname(p);
  }
  return join(await realpath(p), ...rest);
}

export interface RunResult {
  readonly result: EvaluationResult;
  readonly dataCommit: string;
  readonly candidatesPath: string;
  readonly summaryPath: string;
}

export async function run(args: CliArgs): Promise<RunResult> {
  const started = Date.now();
  const dotGit = join(args.dataRepo, '.git');
  const bare = !existsSync(dotGit);
  const gitDir = bare ? args.dataRepo : dotGit;

  const [outReal, dataReal] = await Promise.all([realish(args.out), realpath(args.dataRepo)]);
  if (isInside(outReal, dataReal)) throw new Error(`--out (${args.out}) is inside the data repo; write the output elsewhere`);

  const before = await dataRepoState(args.dataRepo, bare);
  const dataCommit = (await git(args.dataRepo, 'rev-parse', `${args.ref}^{commit}`)).trim();

  const deadMailbox = args.deadMailbox ? parseDeadMailboxList(await readFile(args.deadMailbox, 'utf8')) : null;

  // A store pinned at the evaluated commit is read-only: any write throws.
  const repo = await openRepo({ gitDir });
  const store = (await openStore(repo, { validators: PUBLIC_SHEET_SCHEMAS, ref: dataCommit })) as unknown as PublicStore;
  const state = await loadInMemoryState(store);

  const pathFor: PathFor = async (sheet, record) => {
    const s = (store as unknown as Record<string, { pathForRecord(r: object): Promise<string> }>)[sheet];
    if (!s) throw new Error(`batch-cleanup: no sheet '${sheet}'`);
    return `${sheet}/${await s.pathForRecord(record)}.toml`;
  };

  const result = await evaluate(state, {
    deadMailbox,
    notContributions: args.notContributions,
    now: args.now,
    pathFor,
  });

  const after = await dataRepoState(args.dataRepo, bare);
  if (after.head !== before.head || after.status !== before.status) {
    throw new Error('batch-cleanup: the data repo changed during the run (HEAD or git status); refusing to write output');
  }

  const jsonl = candidatesJsonl(result.rows);
  const summary = summaryMarkdown(result, {
    dataRepo: args.dataRepo,
    dataCommit,
    ref: args.ref,
    generatedAt: args.now.toISOString(),
    deadMailboxFile: args.deadMailbox,
    notContributions: args.notContributions,
    runtimeMs: Date.now() - started,
  });
  assertNoEmail('candidates.jsonl', jsonl);
  assertNoEmail('summary.md', summary);

  await mkdir(args.out, { recursive: true });
  const candidatesPath = join(args.out, 'candidates.jsonl');
  const summaryPath = join(args.out, 'summary.md');
  await writeFile(candidatesPath, jsonl);
  await writeFile(summaryPath, summary);
  return { result, dataCommit, candidatesPath, summaryPath };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const started = Date.now();
  const { result, dataCommit, candidatesPath, summaryPath } = await run(args);
  const by = (k: 'class' | 'disposition') => {
    const m = new Map<string, number>();
    for (const r of result.rows) m.set(r[k], (m.get(r[k]) ?? 0) + 1);
    return [...m.entries()].map(([a, n]) => `${a}=${n}`).join(' ');
  };
  console.log(`[batch-cleanup] data commit ${dataCommit}; ${result.rows.length} people in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  console.log(`[batch-cleanup] classes: ${by('class')}`);
  console.log(`[batch-cleanup] dispositions: ${by('disposition')}`);
  console.log(`[batch-cleanup] wrote ${candidatesPath}`);
  console.log(`[batch-cleanup] wrote ${summaryPath}`);
}

const isMain = process.argv[1] !== undefined && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'));
if (isMain) {
  main().catch((err: unknown) => {
    console.error('[batch-cleanup] failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
