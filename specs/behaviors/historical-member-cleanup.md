# Behavior: Historical member cleanup (one-time batch)

## Rule

The `published` dataset still carries thousands of accounts imported from the
old site (laddr) that are spam or that nobody uses. They are cleaned up **once**,
offline, as a reviewed batch, not by the live moderation surfaces:

1. **Evaluate** (offline, read-only): a script reads a checkout of the data repo
   and puts every person in exactly one class, with the reasons and the records
   behind them. It writes nothing to the data repo.
2. **Review**: a person reads the candidate list and confirms, strikes or moves
   entries. Nothing is removed that a person has not seen on that list.
3. **Apply**: the confirmed list becomes one pull request against the data repo
   that runs the [purge cascade](person-lifecycle.md#purge-cascading-hard-delete-admin-only)
   for each confirmed account and, **for spam accounts only**, writes a
   [`spam-purges`](../data-model.md#spampurge) record that blocks the GitHub
   account. A person reviews and merges that pull request.
4. **Afterwards**: the private store's data for the removed ids is deleted and
   the running site picks up the merge. _TBD_: specified when stage 4 is
   planned (the existing [purge-orphans endpoint](../api/moderation.md#post-apiadminprivate-datapurge-orphans)
   and the hot-reload webhook are the expected mechanisms).

The batch is separate from the live moderation agent and from the
[scheduled spam purge](person-lifecycle.md#scheduled-spam-purge). Their guards
(age limits, `legacyId` exclusion, daily caps) are unchanged and do not apply to
the batch; the batch's guard is the human review of stage 2 and of the pull
request in stage 3.

Two kinds of account are in scope (operator decisions):

| Kind | Removed | GitHub account blocked |
| ---- | ------- | ---------------------- |
| Posted spam: the account's own content (bio, project, update, buzz) is promotional, or a person voted it spam | yes | yes (`spam-purges` record) |
| Dead mailbox and contributed nothing, on an account imported from the old site | yes | no |

"Contributed nothing", in the operator's words: no non-spam projects, updates,
buzz, memberships, and a blank about/bio.

## Applies To

- The evaluation script `apps/api/scripts/batch-cleanup-evaluate.ts` (stage 1).
- The later stages, when they are built.
- Not the runtime: the site never reads the batch's output.

## Details

### What is a person's

A person's footprint is exactly what an administrator's
[Purge](person-lifecycle.md#purge-cascading-hard-delete-admin-only) of that
person deletes: their project memberships, help-wanted interest, event RSVPs,
person tag-assignments, authored project updates, posted buzz, authored blog
posts, agent grants, their private data, and the projects they created that
nobody else touched (with everything on those projects). The evaluator computes
this by running the site's own purge code against a recording transaction that
writes nothing, so the batch and the site can never disagree on what a removal
takes.

A project is the person's when they created it (`createdById`, else
`maintainerId` for records without it), the site's rule. A project the person
created that **anyone else touched** (the `shared_project` rule in
[api/moderation.md → Agent purges](../api/moderation.md#agent-purges)) is never
taken by the batch, and its creator is never a removal candidate without a
person's decision. Neither is a maintainer of a project with other members.

Help-wanted roles a person posted on a project someone else touched are not in
the purge cascade (the cascade deletes roles only with their project). The
evaluator counts them as the person's contribution so it never proposes removing
their author.

### Votes

Votes are read the site's way: only votes on **this account** count
([api/moderation.md → Votes belong to one account](../api/moderation.md#votes-belong-to-one-account)).

| Vote on the account | Effect in the batch |
| ------------------- | ------------------- |
| any `human-*` `legit` | `protected` |
| any `agent-*` `legit` | `protected` (as the offline prune treats it: any `legit` protects) |
| latest `human-*` is `spam`, no human `legit` | a spam signal (`human-spam-vote`) |
| `agent-*` `spam` only | never enough on its own; the row is flagged for review |

### Classes

Every person gets exactly one class, decided in this order:

| Order | Class | When |
| ----- | ----- | ---- |
| 1 | `protected` | `accountLevel` is `staff` or `administrator`; an agent account (holds any grant); or a `legit` vote on the account (table above). |
| 2 | `spam-content` | At least one [spam signal](#spam-signals) fires **and** no [hold](#holds) applies. |
| 3 | `contributed` | Has any non-spam contribution, or a spam signal fired but a hold applies (then flagged `needsReview`). |
| 4 | `empty` | Contributed nothing: blank bio, no non-spam created project, membership, update or buzz, and nothing in a [silent category](#silent-categories). |

### Spam signals

Deterministic rules over the account's own content. No model calls, no network.
Each signal names the record it fired on (the evidence path, as in
[`spam-purges` evidence](../data-model.md#spampurge)).

A **link** is any URL the site's own URL test (the purge-reason check in
[api/moderation.md](../api/moderation.md#post-apiadminmembersslugpurge)) finds,
plus the target of a markdown, HTML or BBCode link. A link is **outbound** unless
its host is a code or profile host (GitHub, GitLab, Bitbucket, LinkedIn, X /
Twitter, Code for Philly's own domains) or it is the person's **own-name site**
(a host label containing a 4+ letter token of the person's full name or slug).

| Signal | Fires when |
| ------ | ---------- |
| `human-spam-vote` | the latest human vote on the account is `spam` and no human voted `legit`. |
| `bio-keyword-link` | the bio has an outbound link and a commercial term (the term list lives with the script and is reported with each run). |
| `bio-keyword-anchor` | the bio has a link whose visible text (not itself a URL) contains a commercial term: the anchor-text pattern of SEO spam. Fires even on an own-name site. |
| `bio-link-farm` | the bio has three or more outbound links to one host. |
| `project-keyword-link` | a project the person created that nobody else touched has an outbound link (in its text, or its users/developers URL) and a commercial term in its title, summary or overview. |
| `update-keyword-link` | an update they authored has an outbound link and a commercial term. |
| `buzz-keyword` | a buzz item they posted has a commercial term in its headline or summary. |

Conservative by design: a promotional-looking bio **without** an outbound link,
an own-name site with commercial terms, or an agent `spam` vote alone does not
make `spam-content`; the row is `contributed` (for a bio) and flagged
`needsReview` with the reason.

### Holds

A hold keeps a person who tripped a spam signal out of `spam-content` (they are
`contributed`, `needsReview`):

| Hold | When |
| ---- | ---- |
| `shared-project` | they created a project anyone else touched. |
| `maintains-shared-project` | they maintain (flag or `maintainerId`) a project with another member. |
| `non-spam-contribution` | they have a contribution no spam signal fired on: a membership on a project they did not create, an update or buzz item, a non-spam created project, an RSVP, a blog post, help-wanted interest or a role. |

Unlike an agent purge, a plain membership on someone else's project holds: the
imported memberships do not say who added them.

### Silent categories

The operator's definition names projects, updates, buzz, memberships and the
bio. It is silent on event RSVPs, blog posts, help-wanted interest, help-wanted
roles posted, person tags and an uploaded avatar. Until the operator decides,
each of these **counts as a contribution** (the person is `contributed`, reason
`silent:<category>`), and the summary reports how many accounts each one keeps
out of `empty`. The script takes `--not-contributions=<category,…>` so a
decided category can be re-run without a code change.

### Dead mailbox (input)

The public data repo holds no email addresses, so the evaluator cannot tell a
dead mailbox. It takes an optional **dead-mailbox list**, produced elsewhere
from the private store: a text file with one person **id** (UUID) per line;
blank lines, `#` comments and anything after the first whitespace on a line are
ignored. Ids, not slugs: an id names one account forever, while a slug can be
renamed or, after a purge, taken by a different person, so a list keyed by slug
could remove the wrong account. A line containing `@` is refused and the run
fails, so an email address never enters the batch. Ids that match no person are
counted and reported.

### Disposition

The class and the dead-mailbox list give each person a disposition, the
proposal stage 2 reviews:

| Disposition | When |
| ----------- | ---- |
| `remove-and-block` | `spam-content` |
| `remove` | `empty`, on the dead-mailbox list, imported (has a `legacyId`) |
| `review` | `empty` on the list but signed up on this site; or `contributed` with `needsReview` |
| `awaiting-mailbox` | `empty`, not on the list (without the list, every `empty` person): not eligible for removal on its own |
| `keep` | everyone else |

Each row also carries flags that are reported but do not change the
disposition: `deactivated` (`deletedAt` set), `runtime-sweep-queued` (the
scheduled spam purge will take them anyway), `agent-spam-vote`,
`shared-only-with-candidates` (a hold that would lift if the other removal
candidates went in the same batch), `dead-mailbox`.

### Output

Written to an output directory that is never inside the data checkout (default
`.batch-cleanup/` at the code repo root, ignored by git):

- `candidates.jsonl`: one line per person: `personId`, `slug`, `class`,
  `disposition`, `reasons`, `flags`, `evidence` (data-repo paths with the
  field), `cascade` (what a purge of them alone would delete: counts by sheet,
  record paths, project slugs, whether private data goes), `origin`
  (`imported` | `signed-up`), `createdAt`, `deadMailbox`.
- `summary.md`: the data commit evaluated, counts per class, disposition,
  reason and flag, imported vs signed-up, the whole-batch cascade for the
  removal candidates, the open questions with the number of accounts each
  affects, and the term list used.

No email address appears anywhere: there is none in the input and the
dead-mailbox list refuses one.

### Read-only

The evaluator opens the data repo through a read-only store pinned at a ref
(writes throw), never opens a file in the checkout for writing, refuses an output
directory inside the checkout, and checks at the end that the checkout's HEAD
and `git status` are what they were at the start.

## Relationship to other specs

- [person-lifecycle.md](person-lifecycle.md): the purge cascade the batch
  reuses; the scheduled spam purge it does not replace.
- [spam-exclusion.md](spam-exclusion.md): the earlier offline prune, which
  reads machine verdicts from the private spam-detection repo. The batch does not
  read those verdicts.
- [api/moderation.md](../api/moderation.md): votes on one account, the
  `shared_project` rule, `spam-purges` evidence paths.
