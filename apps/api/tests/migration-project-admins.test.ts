/**
 * Migration: single maintainers → project admins
 * (scripts/migrations/202611290000-project-admins.ts).
 *
 * Fixtures are old-shape records (isMaintainer on memberships, maintainerId
 * on projects) committed as raw TOML on a repo whose sheet configs declare
 * the current contracts. People are made up.
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { migrateProjectAdmins } from '../scripts/migrations/202611290000-project-admins.js';
import { loadInMemoryState } from '../src/store/memory/loader.js';
import { openPublicStore } from '../src/store/public.js';
import { createFullDataRepo } from './helpers/test-full-repo.js';

const exec = promisify(execFile);
const GITSHEETS_CLI = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'node_modules', '.bin', 'gitsheets');
/** The published contract documents (immutable), for adopting an older version. */
const CONTRACTS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'contracts', 'codeforphilly.org');

const NOW = '2026-05-15T18:42:00Z';
const id = (n: number): string => `01951a3c-0000-7000-8000-${String(n).padStart(12, '0')}`;
const PEOPLE = { alice: id(1), bob: id(2), carol: id(3), dave: id(4), erin: id(5) };
const PROJECTS = { alpha: id(10), beta: id(11) };

let data: { path: string; cleanup: () => Promise<void> };

async function git(...args: string[]): Promise<string> {
  return (await exec('git', ['--git-dir', data.path, ...args])).stdout.trim();
}

const toml = (fields: Record<string, string | number | boolean>): string =>
  `${Object.entries(fields)
    .map(([k, v]) => `${k} = ${typeof v === 'string' ? JSON.stringify(v) : String(v)}`)
    .join('\n')}\n`;

async function seedFiles(files: Record<string, string>): Promise<void> {
  const wt = await mkdtemp(join(tmpdir(), 'cfp-migrate-admins-'));
  try {
    const run = (...args: string[]) => exec('git', args, { cwd: wt });
    await exec('git', ['clone', '--no-local', data.path, wt]);
    await run('config', 'user.email', 'test@example.org');
    await run('config', 'user.name', 'cfp test');
    await run('config', 'commit.gpgsign', 'false');
    await run('config', 'core.hooksPath', '/dev/null');
    for (const [rel, content] of Object.entries(files)) {
      await mkdir(dirname(join(wt, rel)), { recursive: true });
      await writeFile(join(wt, rel), content);
      await run('add', rel);
    }
    await run('commit', '-m', 'seed old-shape records');
    await run('push', 'origin', 'main');
  } finally {
    await rm(wt, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

const membership = (n: number, project: string, person: string, extra: Record<string, string | boolean> = {}) =>
  toml({ id: id(n), projectSlug: project, personSlug: person, joinedAt: NOW, createdAt: NOW, updatedAt: NOW, ...extra });

/**
 * alpha: maintainerId = alice (her flag is false), bob isMaintainer, carol plain.
 * beta:  maintainerId = dave, who has no membership; erin plain → no admin.
 */
async function seedOldShape(): Promise<void> {
  const files: Record<string, string> = {};
  for (const [slug, pid] of Object.entries(PEOPLE)) {
    files[`people/${slug}.toml`] = toml({ id: pid, slug, fullName: slug, accountLevel: 'user', createdAt: NOW, updatedAt: NOW });
  }
  files['projects/alpha.toml'] = toml({
    id: PROJECTS.alpha, slug: 'alpha', title: 'Alpha', stage: 'testing', featured: false,
    maintainerId: PEOPLE.alice, createdAt: NOW, updatedAt: NOW,
  });
  files['projects/beta.toml'] = toml({
    id: PROJECTS.beta, slug: 'beta', title: 'Beta', stage: 'testing', featured: false,
    maintainerId: PEOPLE.dave, createdAt: NOW, updatedAt: NOW,
  });
  files['project-memberships/alpha/alice.toml'] = membership(20, 'alpha', 'alice', { isMaintainer: false, role: 'Founder' });
  files['project-memberships/alpha/bob.toml'] = membership(21, 'alpha', 'bob', { isMaintainer: true });
  files['project-memberships/alpha/carol.toml'] = membership(22, 'alpha', 'carol', { role: 'Designer' });
  files['project-memberships/beta/erin.toml'] = membership(23, 'beta', 'erin', { isMaintainer: false });
  await seedFiles(files);
}

beforeEach(async () => {
  data = await createFullDataRepo();
  await seedOldShape();
});

afterEach(async () => {
  await data.cleanup();
});

describe('project-admins migration', () => {
  it('makes every membership a legacy member and admins from isMaintainer ∪ maintainerId', async () => {
    const result = await migrateProjectAdmins({ dataRepo: data.path, branch: 'main' });
    expect(result).toMatchObject({ membershipsMigrated: 4, admins: 2, projectsMigrated: 2, projectsWithoutAdmin: 1 });
    expect(result.commitHash).toBe(await git('rev-parse', 'main'));
    expect(await git('log', '-1', '--format=%B', 'main')).toContain('Action: migrate.project-admins');

    for (const path of ['alpha/alice', 'alpha/bob', 'alpha/carol', 'beta/erin']) {
      const rec = await git('show', `main:project-memberships/${path}.toml`);
      expect(rec, path).toContain('state = "member"');
      expect(rec, path).toContain('via = "legacy"');
      expect(rec, path).toContain(`followedAt = "${NOW}"`);
      expect(rec, path).toContain(`joinedAt = "${NOW}"`);
      expect(rec, path).not.toContain('isMaintainer');
    }
    expect(await git('show', 'main:project-memberships/alpha/alice.toml')).toContain('role = "Founder"');
    expect(await git('show', 'main:project-memberships/alpha/carol.toml')).toContain('role = "Designer"');
    for (const slug of ['alpha', 'beta']) {
      expect(await git('show', `main:projects/${slug}.toml`)).not.toContain('maintainerId');
    }
    // dave named by maintainerId but had no membership: none is created.
    await expect(git('show', 'main:project-memberships/beta/dave.toml')).rejects.toThrow();

    const { store } = await openPublicStore(data.path);
    const state = await loadInMemoryState(store);
    expect([...(state.adminsByProject.get('alpha') ?? [])].sort()).toEqual(['alice', 'bob']);
    expect(state.adminsByProject.get('beta')).toBeUndefined();

    // gitsheets' own conformance gate agrees with the v3 contracts.
    await exec(GITSHEETS_CLI, ['contracts', 'verify', '--git-dir', data.path, '--ref', 'main']);
  });

  it('is idempotent: a second run makes no commit', async () => {
    const first = await migrateProjectAdmins({ dataRepo: data.path, branch: 'main' });
    const second = await migrateProjectAdmins({ dataRepo: data.path, branch: 'main' });
    expect(second.commitHash).toBeNull();
    expect(second).toMatchObject({ membershipsMigrated: 0, projectsMigrated: 0, admins: 2, projectsWithoutAdmin: 1 });
    expect(await git('rev-parse', 'main')).toBe(first.commitHash);
  });

  it('runs on a branch still declaring v2, whose records then pass the v3 contracts (deploy order)', async () => {
    const config = (sheet: string, v: number, root: string, path: string): string =>
      `[gitsheet]\nroot = '${root}'\npath = '${path}'\nimplements = ["codeforphilly.org/${sheet}/v${v}"]\n`;
    const declare = (v: number) =>
      seedFiles({
        '.gitsheets/project-memberships.toml': config('project-memberships', v, 'project-memberships', '${{ projectSlug }}/${{ personSlug }}'),
        '.gitsheets/projects.toml': config('projects', v, 'projects', '${{ slug }}'),
      });
    // Old-shape records fail v3, so adoption must come after the migration.
    await expect(exec(GITSHEETS_CLI, ['contracts', 'verify', '--git-dir', data.path, '--ref', 'main'])).rejects.toThrow();
    // The vendored mirror carries only v3 now, as the data repo does; vendor
    // the published v2 documents so the branch can still declare them.
    for (const sheet of ['project-memberships', 'projects']) {
      await exec(GITSHEETS_CLI, [
        'contracts', 'adopt', join(CONTRACTS_DIR, sheet, 'v2.json'),
        '--git-dir', data.path, '--commit-to', 'main', '--message', `adopt ${sheet} v2`,
        '--author-name', 'cfp test', '--author-email', 'test@example.org',
      ]);
    }
    await declare(2);
    const result = await migrateProjectAdmins({ dataRepo: data.path, branch: 'main' });
    expect(result.membershipsMigrated).toBe(4);
    await exec(GITSHEETS_CLI, ['contracts', 'verify', '--git-dir', data.path, '--ref', 'main']);
    await declare(3);
    await exec(GITSHEETS_CLI, ['contracts', 'verify', '--git-dir', data.path, '--ref', 'main']);
  });

  it('a dry run counts without writing', async () => {
    const before = await git('rev-parse', 'main');
    const result = await migrateProjectAdmins({ dataRepo: data.path, branch: 'main', dryRun: true });
    expect(result.commitHash).toBeNull();
    expect(result.membershipsMigrated).toBe(4);
    expect(await git('rev-parse', 'main')).toBe(before);
  });
});
