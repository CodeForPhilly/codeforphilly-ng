/**
 * Migration: needs filled by several members
 * (scripts/migrations/202611290100-help-wanted-fills.ts), against old-shape
 * fixtures committed as raw TOML. Made-up records only.
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { migrateHelpWantedFills } from '../scripts/migrations/202611290100-help-wanted-fills.js';
import { createFullDataRepo } from './helpers/test-full-repo.js';

const exec = promisify(execFile);
const GITSHEETS_CLI = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'node_modules', '.bin', 'gitsheets');
const NOW = '2026-05-15T18:42:00Z';
const id = (n: number): string => `01951a3c-0000-7000-8000-${String(n).padStart(12, '0')}`;

let data: { path: string; cleanup: () => Promise<void> };
const git = async (...args: string[]) => (await exec('git', ['--git-dir', data.path, ...args])).stdout.trim();
const toml = (f: Record<string, string | number>) =>
  `${Object.entries(f).map(([k, v]) => `${k} = ${typeof v === 'string' ? JSON.stringify(v) : String(v)}`).join('\n')}\n`;

async function seed(files: Record<string, string>): Promise<void> {
  const wt = await mkdtemp(join(tmpdir(), 'cfp-migrate-fills-'));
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
    await run('commit', '-m', 'seed');
    await run('push', 'origin', 'main');
  } finally {
    await rm(wt, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

const role = (n: number, extra: Record<string, string>) =>
  toml({ id: id(n), projectSlug: 'proj', postedById: id(1), title: `Need ${n}`, description: 'Help.', createdAt: NOW, updatedAt: NOW, ...extra });

beforeEach(async () => {
  data = await createFullDataRepo();
  await seed({
    'people/ada.toml': toml({ id: id(1), slug: 'ada', fullName: 'Ada', accountLevel: 'user', createdAt: NOW, updatedAt: NOW }),
    'projects/proj.toml': toml({ id: id(2), slug: 'proj', title: 'Proj', stage: 'testing', createdAt: NOW, updatedAt: NOW }),
    [`help-wanted-roles/proj/${id(10)}.toml`]: role(10, { status: 'filled', filledById: id(1), filledAt: NOW }),
    [`help-wanted-roles/proj/${id(11)}.toml`]: role(11, { status: 'open' }),
  });
});
afterEach(async () => {
  await data.cleanup();
});

describe('help-wanted fills migration', () => {
  it('turns filledById into filledByIds in one commit and counts interest records; a second run is a no-op', async () => {
    const first = await migrateHelpWantedFills({ dataRepo: data.path, branch: 'main' });
    expect(first).toMatchObject({ rolesMigrated: 2, interestRecords: 0 });
    expect(first.commitHash).toBe(await git('rev-parse', 'main'));
    const filled = await git('show', `main:help-wanted-roles/proj/${id(10)}.toml`);
    expect(filled).toContain(`filledByIds = ["${id(1)}"]`);
    expect(filled).not.toContain('filledById =');
    expect(await git('show', `main:help-wanted-roles/proj/${id(11)}.toml`)).toContain("filledByIds = []");
    await exec(GITSHEETS_CLI, ['contracts', 'verify', '--git-dir', data.path, '--ref', 'main']);

    const second = await migrateHelpWantedFills({ dataRepo: data.path, branch: 'main' });
    expect(second).toMatchObject({ rolesMigrated: 0, commitHash: null });
    expect(await git('rev-parse', 'main')).toBe(first.commitHash);
  });

  it('reports interest records left in the retired sheet', async () => {
    await seed({ [`help-wanted-interest/${id(10)}/bob.toml`]: toml({ id: id(20), roleId: id(10), personSlug: 'bob', createdAt: NOW }) });
    const r = await migrateHelpWantedFills({ dataRepo: data.path, branch: 'main', dryRun: true });
    expect(r).toMatchObject({ interestRecords: 1, commitHash: null, rolesMigrated: 2 });
  });
});
