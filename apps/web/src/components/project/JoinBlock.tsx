/**
 * The Join block at the top of the project sidebar: the caller's
 * relationship to the project (specs/screens/project-detail.md → Join).
 */
import { useState } from 'react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { api, ApiError, type ProjectDetail } from '@/lib/api';

interface JoinBlockProps {
  project: ProjectDetail;
  signedIn: boolean;
  /** Refetch the project after a change. */
  onChanged: () => Promise<unknown>;
}

export function JoinBlock({ project, signedIn, onChanged }: JoinBlockProps) {
  const viewer = project.viewer;
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const followingLine =
    project.followerCount > 0 ? (
      <p className="text-xs text-muted-foreground">{project.followerCount} following</p>
    ) : null;
  const errorLine = error ? (
    <p className="text-sm text-destructive" role="alert">
      {error}
    </p>
  ) : null;
  const muteItem = viewer ? (
    <DropdownMenuItem onSelect={() => void run(() => api.projects.setMuted(project.slug, !viewer.muted))}>
      {viewer.muted ? 'Unmute emails' : 'Mute emails'}
    </DropdownMenuItem>
  ) : null;

  if (!signedIn) {
    return (
      <section aria-label="Join this project" className="space-y-2">
        <Button asChild variant="outline" className="w-full">
          <Link to={`/login?return=${encodeURIComponent(`/projects/${project.slug}`)}`}>
            Sign in to follow or apply
          </Link>
        </Button>
        {followingLine}
      </section>
    );
  }

  if (viewer?.state === 'member') {
    return (
      <section aria-label="Your membership" className="space-y-2">
        <div className="flex items-center justify-between gap-2 rounded-md border border-border p-3">
          <p className="text-sm">
            You're a member
            {viewer.isAdmin && (
              <span className="ml-2 inline-flex items-center rounded-full bg-primary/15 text-primary px-1.5 py-0.5 text-xs">
                Admin
              </span>
            )}
            {viewer.muted && <span className="ml-2 text-xs text-muted-foreground">(emails muted)</span>}
          </p>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="ghost" aria-label="Membership options" disabled={busy}>
                ⋯
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {muteItem}
              <DropdownMenuItem onSelect={() => setLeaveOpen(true)}>Leave project</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        {followingLine}
        {errorLine}
        <LeaveDialog project={project} open={leaveOpen} onOpenChange={setLeaveOpen} onChanged={onChanged} />
      </section>
    );
  }

  if (viewer?.state === 'follower') {
    return (
      <section aria-label="Following this project" className="space-y-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" className="w-full" disabled={busy}>
              Following ✓{viewer.muted ? ' (muted)' : ''}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {muteItem}
            <DropdownMenuItem onSelect={() => void run(() => api.projects.unfollow(project.slug))}>
              Unfollow
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {followingLine}
        {errorLine}
      </section>
    );
  }

  if (viewer === null && project.permissions.canFollow) {
    return (
      <section aria-label="Join this project" className="space-y-2">
        <Button className="w-full" disabled={busy} onClick={() => void run(() => api.projects.follow(project.slug))}>
          {busy ? 'Following…' : 'Follow'}
        </Button>
        {followingLine}
        {errorLine}
      </section>
    );
  }

  return followingLine ? <section className="space-y-2">{followingLine}</section> : null;
}

function LeaveDialog({
  project,
  open,
  onOpenChange,
  onChanged,
}: {
  project: ProjectDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged: () => Promise<unknown>;
}) {
  const [alsoUnfollow, setAlsoUnfollow] = useState(false);
  const [lastAdmin, setLastAdmin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = (o: boolean) => {
    if (!o) {
      setAlsoUnfollow(false);
      setLastAdmin(false);
      setError(null);
    }
    onOpenChange(o);
  };

  const leave = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.projects.leave(project.slug, { alsoUnfollow, confirmLastAdmin: lastAdmin });
      close(false);
      await onChanged();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'last_admin') setLastAdmin(true);
      else setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Leave {project.title}?</DialogTitle>
          <DialogDescription>
            You'll come off the member list. Unless you also stop following, you'll still get the
            project's updates by email.
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2 py-2">
          <Checkbox id="leave-unfollow" checked={alsoUnfollow} onCheckedChange={(v) => setAlsoUnfollow(v === true)} />
          <Label htmlFor="leave-unfollow">Also stop following</Label>
        </div>
        {lastAdmin && (
          <p className="text-sm text-amber-800 bg-amber-50 border border-amber-300 rounded-md p-3" role="alert">
            You're the project's last active admin. If you leave, the project will have no admin: nobody
            can accept applications or manage members until site staff add one.
          </p>
        )}
        {error && (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => close(false)} disabled={busy}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={() => void leave()} disabled={busy}>
            {busy ? 'Leaving…' : lastAdmin ? 'Leave anyway' : 'Leave project'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
