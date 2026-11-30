/**
 * /projects/:slug/applications — specs/screens/project-applications.md.
 * Project admins and staff decide applications here. Facts, never verdicts;
 * a close is never called a rejection.
 */
import { useState } from 'react';
import { Link, Navigate, useLocation, useParams, useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Breadcrumbs } from '@/components/Breadcrumbs';
import { PersonAvatar } from '@/components/PersonAvatar';
import { useAuth } from '@/hooks/useAuth';
import { api, ApiError, type ApplicationListItem } from '@/lib/api';
import { formatAbsoluteDate, formatRelativeTime } from '@/lib/time';

const TABS = [
  { status: 'open', label: 'Open' },
  { status: 'accepted', label: 'Accepted' },
  { status: 'closed', label: 'Closed' },
] as const;
type Tab = (typeof TABS)[number]['status'];

const NOTE_MAX = 1000;

function decisionLine(item: ApplicationListItem): string | null {
  const a = item.application;
  const when = a.decidedAt ?? a.closedAt;
  const ago = when ? `, ${formatRelativeTime(when)}` : '';
  const via = a.decidedVia === 'agent' ? ' via the ops bot' : '';
  if (a.status === 'accepted') return `Accepted by ${a.decidedBy?.fullName ?? 'an admin'}${ago}${via}`;
  if (a.status === 'closed') {
    if (a.closedBy === 'applicant') return `Closed by the applicant${ago}`;
    if (a.closedBy === 'site') return 'Closed — no one got to it in 30 days';
    return `Closed by ${a.decidedBy?.fullName ?? 'an admin'}${ago}${via}`;
  }
  return null;
}

export function ProjectApplications() {
  const slug = useParams()['slug']!;
  const location = useLocation();
  const { person, loading: authLoading } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const raw = searchParams.get('status');
  const tab: Tab = raw === 'accepted' || raw === 'closed' ? raw : 'open';
  const [accepting, setAccepting] = useState<ApplicationListItem | null>(null);
  const [closing, setClosing] = useState<ApplicationListItem | null>(null);

  const projectQ = useQuery({ queryKey: ['project', slug], queryFn: () => api.projects.get(slug), enabled: !!person });
  const listQ = useQuery({
    queryKey: ['project-applications', slug, tab],
    queryFn: () => api.projects.applications(slug, { status: tab }),
    enabled: !!person,
  });

  if (authLoading) return <div className="container mx-auto px-4 py-12 text-muted-foreground">Loading…</div>;
  if (!person) return <Navigate to={`/login?return=${encodeURIComponent(location.pathname + location.search)}`} replace />;

  const forbidden = listQ.error instanceof ApiError && listQ.error.status === 403;
  if (forbidden) {
    return (
      <div className="container mx-auto px-4 py-16 text-center">
        <h1 className="text-2xl font-bold mb-2">You can't see this page</h1>
        <p className="text-muted-foreground mb-4">Only this project's admins and site staff can see its applications.</p>
        <Link to={`/projects/${slug}`} className="text-primary hover:underline">Back to the project</Link>
      </div>
    );
  }

  const project = projectQ.data?.data;
  const counts = listQ.data?.metadata.counts;
  const items = listQ.data?.data ?? [];

  return (
    <>
      <Breadcrumbs
        items={[
          { label: 'Projects', href: '/projects' },
          { label: project?.title ?? slug, href: `/projects/${slug}` },
          { label: 'Applications' },
        ]}
      />
      <div className="container mx-auto px-4 py-8 max-w-3xl">
        <h1 className="text-3xl font-bold mb-1">Applications</h1>
        <p className="mb-4">
          <Link to={`/projects/${slug}`} className="text-primary hover:underline">{project?.title ?? slug}</Link>
        </p>
        <nav aria-label="Application status" className="flex gap-2 mb-2">
          {TABS.map((t) => (
            <Button
              key={t.status}
              size="sm"
              variant={tab === t.status ? 'default' : 'outline'}
              aria-current={tab === t.status ? 'page' : undefined}
              onClick={() => setSearchParams(t.status === 'open' ? {} : { status: t.status })}
            >
              {t.label}
              {t.status === 'open' && counts ? ` (${counts.open})` : ''}
            </Button>
          ))}
        </nav>
        <p className="text-sm text-muted-foreground mb-6">
          Applicants can't see each other, and only this project's admins and site staff can see this page.
        </p>

        {listQ.isLoading ? (
          <p className="text-muted-foreground">Loading applications…</p>
        ) : items.length === 0 ? (
          <p className="text-muted-foreground">{tab === 'open' ? 'No open applications.' : 'None yet.'}</p>
        ) : (
          <ul className="space-y-4">
            {items.map((item) => {
              const a = item.application;
              const decision = decisionLine(item);
              return (
                <li key={`${item.person.slug}-${a.submittedAt}`} className="rounded-lg border border-border bg-card p-4 space-y-3">
                  <div className="flex items-center gap-3">
                    <PersonAvatar person={item.person} size={40} />
                    <div>
                      {item.person.slug ? (
                        <Link to={`/members/${item.person.slug}`} className="font-semibold hover:underline">
                          {item.person.fullName}
                        </Link>
                      ) : (
                        <span className="font-semibold">{item.person.fullName}</span>
                      )}
                      <p className="text-xs text-muted-foreground">
                        Joined {formatRelativeTime(item.applicant.accountCreatedAt)} ·{' '}
                        {item.applicant.hasGitHubLink ? 'GitHub linked' : 'No GitHub linked'} ·{' '}
                        {item.applicant.memberOf.length > 0 ? (
                          <>
                            Member of:{' '}
                            {item.applicant.memberOf.map((p, i) => (
                              <span key={p.slug}>
                                {i > 0 && ', '}
                                <Link to={`/projects/${p.slug}`} className="hover:underline">{p.title}</Link>
                              </span>
                            ))}
                          </>
                        ) : (
                          'Not on any other project'
                        )}
                      </p>
                    </div>
                  </div>
                  <div className="text-sm">
                    <span className="font-medium">Needs picked: </span>
                    {a.roles.length === 0 ? (
                      <span className="text-muted-foreground">none</span>
                    ) : (
                      <span className="inline-flex flex-wrap gap-1 align-middle">
                        {a.roles.map((r) => (
                          <span key={r.id} className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-xs">
                            {r.title}
                            {r.status !== 'open' && <span className="ml-1 text-muted-foreground">({r.status})</span>}
                          </span>
                        ))}
                      </span>
                    )}
                  </div>
                  {a.offer && (
                    // Plain text: line breaks kept, never linked or rendered as markdown.
                    <p className="text-sm whitespace-pre-wrap break-words border-l-2 border-border pl-3">{a.offer}</p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    Applied <time dateTime={a.submittedAt} title={formatAbsoluteDate(a.submittedAt)}>{formatRelativeTime(a.submittedAt)}</time>
                    {decision && <> · {decision}</>}
                  </p>
                  {a.status === 'open' && (
                    <div className="flex gap-2">
                      <Button size="sm" aria-label={`Accept ${item.person.fullName}`} onClick={() => setAccepting(item)}>
                        Accept
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={`Close application from ${item.person.fullName}`}
                        onClick={() => setClosing(item)}
                      >
                        Close application
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {accepting && (
        <AcceptDialog slug={slug} item={accepting} onDone={() => setAccepting(null)} />
      )}
      {closing && <CloseDialog slug={slug} item={closing} onDone={() => setClosing(null)} />}
    </>
  );
}

function useRefresh(slug: string) {
  const queryClient = useQueryClient();
  return async () => {
    await queryClient.invalidateQueries({ queryKey: ['project-applications', slug] });
    await queryClient.invalidateQueries({ queryKey: ['project', slug] });
  };
}

function AcceptDialog({ slug, item, onDone }: { slug: string; item: ApplicationListItem; onDone: () => void }) {
  const refresh = useRefresh(slug);
  const openNeeds = item.application.roles.filter((r) => r.status === 'open');
  const [role, setRole] = useState(item.application.roles[0]?.title ?? '');
  const [fill, setFill] = useState<Set<string>>(new Set());
  const [makeAdmin, setMakeAdmin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.projects.acceptApplication(slug, item.person.slug!, {
        role: role.trim() || null,
        ...(fill.size > 0 ? { fillRoleIds: [...fill] } : {}),
        isAdmin: makeAdmin,
      });
      toast.success(`${item.person.fullName} is now a member`);
      onDone();
      await refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onDone()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Accept {item.person.fullName}</DialogTitle>
          <DialogDescription>They become a member of the project and get a welcome email.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label htmlFor="accept-role">Role</Label>
            <Input id="accept-role" value={role} onChange={(e) => setRole(e.target.value)} maxLength={80} />
          </div>
          {openNeeds.map((r) => (
            <div key={r.id} className="flex items-center gap-2">
              <Checkbox
                id={`fill-${r.id}`}
                checked={fill.has(r.id)}
                onCheckedChange={(v) =>
                  setFill((s) => {
                    const next = new Set(s);
                    if (v === true) next.add(r.id);
                    else next.delete(r.id);
                    return next;
                  })
                }
              />
              <Label htmlFor={`fill-${r.id}`}>Mark filled: {r.title}</Label>
            </div>
          ))}
          <div className="flex items-center gap-2">
            <Checkbox id="accept-admin" checked={makeAdmin} onCheckedChange={(v) => setMakeAdmin(v === true)} />
            <Label htmlFor="accept-admin">Make admin</Label>
          </div>
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onDone} disabled={busy}>Cancel</Button>
          <Button onClick={() => void submit()} disabled={busy}>{busy ? 'Accepting…' : 'Accept'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CloseDialog({ slug, item, onDone }: { slug: string; item: ApplicationListItem; onDone: () => void }) {
  const refresh = useRefresh(slug);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.projects.closeApplication(slug, item.person.slug!, { note: note.trim() === '' ? null : note });
      toast.success('Application closed');
      onDone();
      await refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onDone()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Close application from {item.person.fullName}</DialogTitle>
          <DialogDescription>
            They'll get a short email saying the project isn't taking this on right now, with your note if you
            write one, and that they're still following the project.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5 py-2">
          <Label htmlFor="close-note">Note (optional)</Label>
          <Textarea
            id="close-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={NOTE_MAX}
            rows={4}
            aria-describedby="close-note-hint"
          />
          <p id="close-note-hint" className="text-xs text-muted-foreground">
            Sent to them by email; not saved anywhere. {note.length}/{NOTE_MAX}
          </p>
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onDone} disabled={busy}>Cancel</Button>
          <Button onClick={() => void submit()} disabled={busy}>{busy ? 'Closing…' : 'Close application'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
