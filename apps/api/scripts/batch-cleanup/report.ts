/**
 * The stage-1 outputs — specs/behaviors/historical-member-cleanup.md → Output:
 * `candidates.jsonl` (one line per person) and `summary.md` (counts, the
 * whole-batch cascade, open questions). Counts and slugs only: no record
 * text, and never an email address (assertNoEmail guards every output).
 */
import { COMMERCIAL_TERMS, ALLOWED_HOSTS } from './signals.js';
import { SILENT_CATEGORIES, type CandidateRow, type EvaluationResult, type SilentCategory } from './evaluate.js';

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;

/** Refuse output that carries anything shaped like an email address. */
export function assertNoEmail(name: string, text: string): void {
  if (EMAIL_RE.test(text)) throw new Error(`batch-cleanup: refusing to write ${name}: it contains an email-shaped string`);
}

export function candidatesJsonl(rows: readonly CandidateRow[]): string {
  return rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '');
}

function tally(values: Iterable<string>): Map<string, number> {
  const out = new Map<string, number>();
  for (const v of values) out.set(v, (out.get(v) ?? 0) + 1);
  return new Map([...out.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
}

function table(header: readonly string[], rows: ReadonlyArray<readonly (string | number)[]>): string {
  const line = (cells: readonly (string | number)[]) => `| ${cells.join(' | ')} |`;
  return [line(header), line(header.map(() => '---')), ...rows.map(line)].join('\n');
}

function countTable(title: string, counts: Map<string, number>): string {
  if (counts.size === 0) return `${title}: none.`;
  return table([title, 'accounts'], [...counts.entries()]);
}

export interface OpenQuestion {
  readonly question: string;
  readonly accounts: number;
  readonly defaultTaken: string;
}

/** The questions the operator's definition or the site's rules leave open, with the accounts each affects. */
export function openQuestions(result: EvaluationResult, notContributions: ReadonlySet<SilentCategory>): OpenQuestion[] {
  const rows = result.rows;
  const qs: OpenQuestion[] = [];
  const unprotected = rows.filter((r) => r.class !== 'protected');
  const counted = (r: CandidateRow) =>
    r.contributions.filter((c) => !c.startsWith('silent:') || !notContributions.has(c.slice(7) as SilentCategory));
  // People kept out of `empty` by silent categories alone.
  const onlySilent = unprotected.filter(
    (r) => r.class === 'contributed' && !r.needsReview && counted(r).length > 0 && counted(r).every((c) => c.startsWith('silent:')),
  );
  for (const cat of SILENT_CATEGORIES) {
    if (notContributions.has(cat)) continue;
    const with_ = onlySilent.filter((r) => r.contributions.includes(`silent:${cat}`)).length;
    const sole = onlySilent.filter((r) => counted(r).length === 1 && counted(r)[0] === `silent:${cat}`).length;
    qs.push({
      question: `Does ${cat} count as a contribution? (the definition names projects, updates, buzz, memberships, bio)`,
      accounts: with_,
      defaultTaken: `counted as a contribution (kept out of empty); ${sole} of these have nothing else and would become empty if it did not`,
    });
  }
  qs.push({
    question: 'Is a dead mailbox plus nothing contributed enough on an account that signed up on this site (not imported)?',
    accounts: rows.filter((r) => r.class === 'empty' && r.origin === 'signed-up').length,
    defaultTaken: 'no: such accounts go to review even when on the dead-mailbox list',
  });
  qs.push({
    question: 'A spam signal fired but the account also has something that is not spam (a hold): remove anyway?',
    accounts: rows.filter((r) => r.reasons.some((x) => x.startsWith('signal:'))).length,
    defaultTaken: 'no: contributed, needs review',
  });
  qs.push({
    question: "A plain membership on someone else's project: does it hold a spam account back? (the live agent purge says no)",
    accounts: rows.filter((r) => r.reasons.includes('held:non-spam-contribution') && counted(r).every((c) => c === 'membership')).length,
    defaultTaken: 'yes for the batch: imported memberships do not say who added them; needs review',
  });
  qs.push({
    question: 'Does an agent legit vote protect an account? (operator named human legit votes)',
    accounts: rows.filter((r) => r.reasons.includes('agent-legit-vote') && !r.reasons.some((x) => x !== 'agent-legit-vote')).length,
    defaultTaken: 'yes, as the offline prune treats any legit verdict',
  });
  qs.push({
    question: 'Human votes disagree (a legit and a later spam): which wins?',
    accounts: rows.filter((r) => r.flags.includes('human-votes-disagree')).length,
    defaultTaken: 'protected: any human legit vote protects (spam-exclusion.md would let the latest decide)',
  });
  qs.push({
    question: 'An agent spam vote with no spam content: enough to remove?',
    accounts: rows.filter((r) => r.flags.includes('agent-spam-vote') && r.class !== 'spam-content').length,
    defaultTaken: 'no: never on its own; a contributed row is flagged for review, an empty row stays empty',
  });
  qs.push({
    question: 'Deactivated accounts (deletedAt set): treat like any other?',
    accounts: rows.filter((r) => r.flags.includes('deactivated')).length,
    defaultTaken: 'classified normally and flagged',
  });
  qs.push({
    question: 'Accounts the scheduled spam purge will take anyway: leave them to it?',
    accounts: rows.filter((r) => r.flags.includes('runtime-sweep-queued')).length,
    defaultTaken: 'classified normally and flagged; stage 3 should skip anything the sweep already purged',
  });
  qs.push({
    question: 'Promotional-looking bio that no rule fires on (own-name site with commercial terms, or terms without any link)',
    accounts: rows.filter((r) => r.reasons.some((x) => x.startsWith('review:bio-'))).length,
    defaultTaken: 'contributed (the bio counts), needs review',
  });
  qs.push({
    question: 'Help-wanted roles posted on a project someone else touched are not in the purge cascade',
    accounts: rows.filter((r) => r.contributions.includes('silent:help-wanted-role')).length,
    defaultTaken: 'counted as a contribution, so their author is never proposed for removal',
  });
  if (result.deadMailboxListed > 0) {
    qs.push({
      question: 'Dead-mailbox ids that match no person (purged since, or a stale list)',
      accounts: result.deadMailboxUnknown,
      defaultTaken: 'ignored and counted',
    });
  }
  return qs;
}

export interface SummaryContext {
  readonly dataRepo: string;
  readonly dataCommit: string;
  readonly ref: string;
  readonly generatedAt: string;
  readonly deadMailboxFile: string | null;
  readonly notContributions: ReadonlySet<SilentCategory>;
  readonly runtimeMs?: number;
}

export function summaryMarkdown(result: EvaluationResult, ctx: SummaryContext): string {
  const rows = result.rows;
  const out: string[] = [];
  out.push('# Historical member cleanup: stage 1 evaluation', '');
  out.push(`- Data commit: \`${ctx.dataCommit}\` (ref \`${ctx.ref}\`)`);
  out.push(`- Generated: ${ctx.generatedAt}${ctx.runtimeMs !== undefined ? ` in ${(ctx.runtimeMs / 1000).toFixed(1)} s` : ''}`);
  out.push(
    `- Dead-mailbox list: ${ctx.deadMailboxFile ? `${result.deadMailboxListed} ids (${result.deadMailboxUnknown} match no person)` : '**none given**: no account is eligible for removal as empty; `empty` rows are `awaiting-mailbox`'}`,
  );
  out.push(`- Silent categories set aside as not contributions: ${ctx.notContributions.size ? [...ctx.notContributions].join(', ') : 'none (all count)'}`);
  out.push(`- People evaluated: ${rows.length}`, '');
  out.push('Spec: `specs/behaviors/historical-member-cleanup.md`. Nothing here removes anyone: stage 2 is a person reviewing this list.', '');

  out.push('## Classes', '');
  const classes = ['protected', 'spam-content', 'contributed', 'empty'] as const;
  out.push(
    table(
      ['class', 'total', 'imported', 'signed-up', 'needs review'],
      classes.map((c) => {
        const rs = rows.filter((r) => r.class === c);
        return [c, rs.length, rs.filter((r) => r.origin === 'imported').length, rs.filter((r) => r.origin === 'signed-up').length, rs.filter((r) => r.needsReview).length];
      }),
    ),
    '',
  );

  out.push('## Dispositions', '');
  const dispositions = ['remove-and-block', 'remove', 'review', 'awaiting-mailbox', 'keep'] as const;
  out.push(
    table(
      ['disposition', 'total', 'imported', 'signed-up'],
      dispositions.map((d) => {
        const rs = rows.filter((r) => r.disposition === d);
        return [d, rs.length, rs.filter((r) => r.origin === 'imported').length, rs.filter((r) => r.origin === 'signed-up').length];
      }),
    ),
    '',
  );

  out.push('## Reasons', '', 'Each account counts once per reason; an account can have several.', '');
  for (const c of classes) {
    const counts = tally(rows.filter((r) => r.class === c).flatMap((r) => [...new Set(r.reasons)]));
    out.push(`### ${c}`, '', countTable('reason', counts), '');
  }

  out.push('## Flags', '', countTable('flag', tally(rows.flatMap((r) => r.flags))), '');

  out.push('## Whole-batch cascade', '');
  out.push(
    `What one purge of all ${result.removalCandidates} removal candidates (\`remove-and-block\` + \`remove\`) would delete, from the site's own cascade:`,
    '',
  );
  const bc = result.batchCascade;
  out.push(countTable('sheet', new Map(Object.entries(bc.counts).sort((a, b) => b[1] - a[1]))), '');
  out.push(`Projects taken: ${bc.projects.length}. Private data deleted for ${result.removalCandidates} ids (stage 4).`, '');

  out.push('## Open questions', '', 'Where the operator\'s definition or the site\'s rules are silent. The default is what this run did.', '');
  out.push(
    table(
      ['question', 'accounts', 'default taken'],
      openQuestions(result, ctx.notContributions).map((q) => [q.question, q.accounts, q.defaultTaken]),
    ),
    '',
  );

  out.push('## Rules used', '');
  out.push(`Allowed (never outbound) hosts: ${ALLOWED_HOSTS.join(', ')}.`, '');
  out.push('Commercial terms:', '');
  for (const [group, terms] of Object.entries(COMMERCIAL_TERMS)) out.push(`- ${group}: ${terms.join(', ')}`);
  out.push('');
  return out.join('\n');
}
