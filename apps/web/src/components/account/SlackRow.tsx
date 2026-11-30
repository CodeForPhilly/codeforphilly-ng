/**
 * The Account screen's Slack row — specs/screens/account.md → Card 1, and
 * specs/api/slack-link.md.
 *
 * Not linked: "Connect Slack" asks for a one-time code and shows it with the
 * instruction to DM it to the ops bot within ten minutes; while the code is
 * live the row polls `GET /api/auth/me` and turns linked when the bot
 * confirms it. Linked: "Connected to Slack ✓ since …", saying whether the
 * site matched it automatically or it was made by code, with Disconnect
 * (after which the site does not reconnect it by itself).
 * The row never shows the Slack user id (the API never sends it here).
 */
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { fetchMeOnce, type SlackLinkStatus } from '@/hooks/useAuth';
import { api, ApiError, type SlackLinkCode } from '@/lib/api';
import { formatAbsoluteDate } from '@/lib/time';

const POLL_MS = 3000;

export function SlackRow({ initial }: { initial: SlackLinkStatus | null }) {
  const [status, setStatus] = useState<SlackLinkStatus>(initial ?? { linked: false, linkedAt: null });
  const [pending, setPending] = useState<SlackLinkCode | null>(null);
  const [busy, setBusy] = useState(false);

  // Poll while a code is live; stop when linked or when it expires.
  useEffect(() => {
    if (!pending) return;
    let cancelled = false;
    const tick = async () => {
      if (Date.parse(pending.expiresAt) <= Date.now()) {
        if (!cancelled) setPending(null);
        return;
      }
      const snap = await fetchMeOnce();
      if (cancelled) return;
      if (snap.slack?.linked) {
        setStatus(snap.slack);
        setPending(null);
        toast.success('Slack connected.');
      }
    };
    const id = window.setInterval(() => void tick(), POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [pending]);

  const connect = async () => {
    setBusy(true);
    try {
      const res = await api.slackLink.issueCode();
      setPending(res.data);
    } catch (err) {
      toast.error(
        err instanceof ApiError && err.status === 429
          ? 'Too many codes in the last hour. Try again later.'
          : err instanceof ApiError
            ? err.message
            : 'Could not get a code',
      );
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    if (
      !window.confirm(
        'Disconnect your Slack account? The ops bot will stop reaching you in Slack, and the site will not reconnect it by itself. You can reconnect with Connect Slack.',
      )
    )
      return;
    setBusy(true);
    try {
      await api.slackLink.disconnect();
      setStatus({ linked: false, linkedAt: null, via: null });
      toast.success('Slack disconnected.');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Could not disconnect');
    } finally {
      setBusy(false);
    }
  };

  const bot = pending?.botDmUrl ? (
    <a href={pending.botDmUrl} target="_blank" rel="noopener noreferrer" className="text-primary underline">
      the ops bot<span className="sr-only"> (opens Slack in a new tab)</span>
    </a>
  ) : (
    'the ops bot'
  );

  return (
    <div className="border-t border-border pt-3 space-y-2">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="font-medium">Slack</div>
          <div className="text-xs text-muted-foreground">
            {status.linked
              ? `Connected to Slack ✓${status.linkedAt ? ` since ${formatAbsoluteDate(status.linkedAt)}` : ''}${
                  status.via === 'auto' ? ' (matched automatically)' : status.via === 'code' ? ' (by code)' : ''
                }`
              : 'Not linked to a Slack account'}
          </div>
        </div>
        {status.linked ? (
          <Button size="sm" variant="outline" onClick={() => void disconnect()} disabled={busy}>
            Disconnect
          </Button>
        ) : (
          !pending && (
            <Button size="sm" onClick={() => void connect()} disabled={busy}>
              Connect Slack
            </Button>
          )
        )}
      </div>
      {status.linked && (
        <p className="text-xs text-muted-foreground">
          Lets the ops bot send you project notices in Slack and act on your replies, such as accepting an
          application you answer there.
        </p>
      )}
      {!status.linked && pending && (
        <div className="rounded-md border border-border bg-muted/40 p-3 space-y-1" aria-live="polite">
          <div className="font-mono text-lg tracking-widest" data-testid="slack-link-code">
            {pending.code}
          </div>
          <p className="text-xs text-muted-foreground">
            Send this code in a direct message to {bot} in the Code for Philly Slack within 10 minutes.
          </p>
        </div>
      )}
    </div>
  );
}
