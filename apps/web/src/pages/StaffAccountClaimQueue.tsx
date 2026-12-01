/**
 * /staff/account-claim — the staff queue of account-claim requests
 * (specs/screens/staff-account-claim-queue.md). Each card says which GitHub
 * user wants to sign in as which member, what approving does, and what the
 * reviewer has to go on.
 */
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/hooks/useAuth';
import { api, ApiError, CLAIM_QUEUE_KEY, type AccountClaimQueueItem } from '@/lib/api';
import { formatAbsoluteDate, formatMonthYear, formatRelativeTime } from '@/lib/time';

const isStaffLevel = (level: string) => level === 'staff' || level === 'administrator';

function GitHubUser({ login }: { login: string }) {
  return (
    <a
      href={`https://github.com/${encodeURIComponent(login)}`}
      target="_blank"
      rel="noopener noreferrer"
      className="font-semibold underline underline-offset-2"
      aria-label={`@${login} on GitHub (opens in new tab)`}
    >
      @{login}
    </a>
  );
}

function Member({ slug, fullName }: { slug: string; fullName: string }) {
  return (
    <>
      <Link to={`/members/${slug}`} className="font-semibold underline underline-offset-2">
        {fullName}
      </Link>{' '}
      (<span className="font-mono">{slug}</span>)
    </>
  );
}

/** The request in one sentence, both sides linked. */
function RequestSentence({ item }: { item: AccountClaimQueueItem }) {
  const target = item.claimedPerson ? (
    <Member slug={item.claimedPerson.slug} fullName={item.claimedPerson.fullName} />
  ) : (
    <>
      the username <span className="font-mono">{item.claimedSlug}</span>
    </>
  );
  if (item.type === 'post-onboarding-merge') {
    return (
      <>
        GitHub user <GitHubUser login={item.requesterGithubLogin} />
        {item.requesterPerson && (
          <>
            , now signed in as{' '}
            <Member slug={item.requesterPerson.slug} fullName={item.requesterPerson.fullName} />,
          </>
        )}{' '}
        wants to merge into {target}.
      </>
    );
  }
  return (
    <>
      GitHub user <GitHubUser login={item.requesterGithubLogin} /> wants to sign in as {target}.
    </>
  );
}

/** Why approve cannot work, if it cannot (one at most). */
function blocker(item: AccountClaimQueueItem): string | null {
  const m = item.claimedPerson;
  if (!m) {
    return 'No member has this username. Approve is not possible; deny it, and if you can tell who they are, reply through the contact in their note.';
  }
  if (m.isAgent) return 'This is an agent account. It cannot be claimed.';
  if (m.githubLogin) return `This member is already linked to GitHub @${m.githubLogin}. Approve is not possible; deny it.`;
  return null;
}

/** What approve does, in one line. */
function consequence(item: AccountClaimQueueItem): string | null {
  const m = item.claimedPerson;
  if (!m) return null;
  if (item.type === 'post-onboarding-merge') {
    const from = item.requesterPerson?.slug ?? 'their new account';
    return `Approve: ${from} is merged into ${m.slug} and deleted; its projects and posts move to ${m.slug}, and @${item.requesterGithubLogin} signs in as ${m.slug}.`;
  }
  return `Approve: @${item.requesterGithubLogin} signs in as ${m.slug} from now on, with its projects and history. The old password stops working.`;
}

function MemberFacts({ m }: { m: NonNullable<AccountClaimQueueItem['claimedPerson']> }) {
  const facts = [
    `Member since ${formatMonthYear(m.createdAt)}`,
    m.imported ? 'Imported from the old site' : 'Created on this site',
    `Member of ${m.memberOfCount} project${m.memberOfCount === 1 ? '' : 's'}`,
    m.githubLogin ? `Already linked to GitHub @${m.githubLogin}` : 'Not linked to GitHub',
  ];
  return <p className="text-sm text-muted-foreground">{facts.join(' · ')}</p>;
}

export function StaffAccountClaimQueue() {
  const { person, loading } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const allowed = !!person && isStaffLevel(person.accountLevel);
  useEffect(() => {
    if (loading) return;
    if (!person) {
      void navigate('/login?return=/staff/account-claim', { replace: true });
      return;
    }
    if (!isStaffLevel(person.accountLevel)) {
      void navigate('/404', { replace: true });
    }
  }, [loading, person, navigate]);

  const queueQ = useQuery({
    queryKey: CLAIM_QUEUE_KEY,
    queryFn: () => api.staffAccountClaim.queue(),
    enabled: allowed,
  });

  const [pendingId, setPendingId] = useState<string | null>(null);
  const [reasons, setReasons] = useState<Record<string, string>>({});

  const setReason = (id: string, val: string) => {
    setReasons((r) => ({ ...r, [id]: val }));
  };

  const decide = async (id: string, decision: 'approve' | 'deny') => {
    setPendingId(id);
    try {
      const reason = reasons[id]?.trim() || undefined;
      if (decision === 'approve') await api.staffAccountClaim.approve(id, reason);
      else await api.staffAccountClaim.deny(id, reason);
      toast.success(decision === 'approve' ? 'Claim approved' : 'Claim denied');
      await queryClient.invalidateQueries({ queryKey: CLAIM_QUEUE_KEY });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : decision === 'approve' ? 'Approve failed' : 'Deny failed');
    } finally {
      setPendingId(null);
    }
  };

  if (loading || !person) {
    return <div className="container mx-auto px-4 py-12 text-muted-foreground">Loading…</div>;
  }
  if (!allowed) return null;

  const items = queueQ.data?.data ?? [];

  return (
    <div className="container mx-auto px-4 py-8 max-w-4xl space-y-6">
      <div className="space-y-2">
        <h1 className="text-2xl font-bold">Account-claim queue</h1>
        <p className="text-sm text-muted-foreground">
          Each request asks to connect a GitHub account to an existing member account. Check the
          note against the member before you approve; approving lets that GitHub account sign in
          as the member.
        </p>
      </div>

      {queueQ.isLoading && <div className="text-sm text-muted-foreground">Loading…</div>}

      {!queueQ.isLoading && items.length === 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Nothing pending</CardTitle>
            <CardDescription>The queue is empty.</CardDescription>
          </CardHeader>
        </Card>
      )}

      {items.map((item) => {
        const blocked = blocker(item);
        const effect = consequence(item);
        const target = item.claimedPerson?.slug ?? item.claimedSlug;
        const noteId = `reason-${item.requestId}`;
        const noteHelpId = `reason-help-${item.requestId}`;
        return (
          <Card key={item.requestId} data-testid={`claim-${item.requestId}`}>
            <CardHeader>
              <CardTitle>
                <h2 className="text-base font-normal leading-relaxed">
                  <RequestSentence item={item} />
                </h2>
              </CardTitle>
              <CardDescription>
                <span className="rounded bg-muted px-1.5 py-0.5 text-xs font-medium">
                  {item.type === 'pre-onboarding' ? 'link' : 'merge'}
                </span>
                {' · requested '}
                <time dateTime={item.submittedAt} title={formatAbsoluteDate(item.submittedAt)}>
                  {formatRelativeTime(item.submittedAt)}
                </time>
              </CardDescription>
              {item.claimedPerson && <MemberFacts m={item.claimedPerson} />}
            </CardHeader>
            <CardContent className="space-y-3">
              {blocked && (
                <div
                  role="note"
                  className="rounded-md bg-yellow-100 dark:bg-yellow-900/30 text-yellow-900 dark:text-yellow-100 px-3 py-2 text-sm"
                >
                  {blocked}
                </div>
              )}
              <div className="space-y-1">
                <h3 className="text-sm font-medium">Their note</h3>
                <div className="rounded-md bg-muted px-3 py-2 text-sm whitespace-pre-wrap break-words">
                  {item.evidence}
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor={noteId}>Staff note (optional)</Label>
                <Textarea
                  id={noteId}
                  aria-describedby={noteHelpId}
                  value={reasons[item.requestId] ?? ''}
                  onChange={(e) => setReason(item.requestId, e.target.value)}
                  rows={2}
                  maxLength={2000}
                />
                <p id={noteHelpId} className="text-xs text-muted-foreground">
                  On approve, the note goes into the public commit log; keep private details out.
                  On deny, it is kept with the request and not sent to the requester; reply to them
                  yourself through the contact in their note.
                </p>
              </div>
              {effect && !blocked && <p className="text-sm">{effect}</p>}
              <div className="flex gap-2">
                {/* The queue renders one card per request, so each button's
                    name says which request it decides. */}
                <Button
                  aria-label={`Approve @${item.requesterGithubLogin} as ${target}`}
                  onClick={() => void decide(item.requestId, 'approve')}
                  disabled={pendingId !== null || blocked !== null}
                >
                  {pendingId === item.requestId ? 'Working…' : 'Approve'}
                </Button>
                <Button
                  variant="outline"
                  aria-label={`Deny @${item.requesterGithubLogin} as ${target}`}
                  onClick={() => void decide(item.requestId, 'deny')}
                  disabled={pendingId !== null}
                >
                  {pendingId === item.requestId ? 'Working…' : 'Deny'}
                </Button>
              </div>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
