/**
 * The need card, shared by the project page, /help-wanted and the home rail
 * (specs/behaviors/help-wanted-roles.md → Display rules across screens).
 *
 * Its one action follows from the role's caller state
 * (specs/api/projects-help-wanted.md → Role shape): Sign in to apply, Member,
 * Application sent ✓, Not taking applications, or Apply. Apply opens the
 * project's apply form with this need ticked. Project admins and staff get
 * a menu with Edit, Mark filled, Close and Reopen.
 */
import { useState } from 'react';
import { Link } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { MoreHorizontalIcon } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { TagChip } from '@/components/TagChip';
import { PersonAvatar } from '@/components/PersonAvatar';
import { MarkdownView } from '@/components/MarkdownView';
import { ApplyDialog } from '@/components/project/ApplyDialog';
import { FillRoleModal } from '@/components/modals/FillRoleModal';
import { PostHelpWantedModal } from '@/components/modals/PostHelpWantedModal';
import { useAuth } from '@/hooks/useAuth';
import { invalidateNeeds } from '@/lib/needs';
import { formatAbsoluteDate, formatRelativeTime } from '@/lib/time';
import { api, ApiError, type HelpWantedRoleResponse, type ProjectDetail } from '@/lib/api';

export type NeedAction = 'sign-in' | 'member' | 'applied' | 'not-taking' | 'apply' | null;

/** Which one action a card shows, in the order the spec gives. */
export function needAction(role: HelpWantedRoleResponse, signedIn: boolean): NeedAction {
  if (!signedIn || role.viewer === null) return 'sign-in';
  if (role.viewer.state === 'member') return 'member';
  if (role.viewer.appliedForThis) return 'applied';
  if (!role.projectHasActiveAdmin) return 'not-taking';
  if (role.permissions.canApply) return 'apply';
  // An applicant whose open application did not pick this need: nothing to offer here.
  return null;
}

function commitmentLabel(hours: number | null): string {
  if (hours === null) return 'Flexible commitment';
  return `~${hours} hrs/week`;
}

interface HelpWantedCardProps {
  role: HelpWantedRoleResponse;
  showProjectLink?: boolean;
  /**
   * Open the apply form with this need ticked. The project page passes its
   * own; elsewhere the card loads the project and opens the form itself.
   */
  onApply?: (role: HelpWantedRoleResponse) => void;
}

export function HelpWantedCard({ role, showProjectLink = true, onApply }: HelpWantedCardProps) {
  const { person } = useAuth();
  const queryClient = useQueryClient();
  const action = needAction(role, person !== null);
  const slug = role.project.slug;
  const [applyProject, setApplyProject] = useState<ProjectDetail | null>(null);
  const [loadingApply, setLoadingApply] = useState(false);
  const [fillOpen, setFillOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const { canEdit, canFill, canClose } = role.permissions;
  const isOpen = role.status === 'open';
  const hasMenu = canEdit || canFill || canClose;

  const apply = async () => {
    if (onApply) {
      onApply(role);
      return;
    }
    setLoadingApply(true);
    try {
      const res = await queryClient.fetchQuery({ queryKey: ['project', slug], queryFn: () => api.projects.get(slug) });
      setApplyProject(res.data);
    } catch {
      toast.error("Couldn't open the apply form.");
    } finally {
      setLoadingApply(false);
    }
  };

  const transition = (kind: 'close' | 'reopen') => {
    if (kind === 'close' && !window.confirm(`Close "${role.title}" without filling?`)) return;
    api.helpWantedRole[kind](slug, role.id)
      .then(() => invalidateNeeds(queryClient, slug))
      .catch((err: unknown) => toast.error(err instanceof ApiError ? err.message : 'Something went wrong.'));
  };

  return (
    <article className="rounded-lg border border-border bg-card p-4">
      {showProjectLink && (
        <div className="flex items-center justify-between mb-2">
          <Link to={`/projects/${slug}`} className="text-sm text-muted-foreground hover:text-primary">
            {role.project.title}
          </Link>
          <span className="inline-flex items-center rounded-full bg-yellow-100 text-yellow-900 dark:bg-yellow-900/30 dark:text-yellow-200 px-2 py-0.5 text-xs font-medium">
            Help Wanted
          </span>
        </div>
      )}

      <div className="flex items-start justify-between gap-2 mb-2">
        <h3 className="text-lg font-semibold">{role.title}</h3>
        {hasMenu && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="icon" variant="ghost" className="h-8 w-8 shrink-0" aria-label={`Manage ${role.title}`}>
                <MoreHorizontalIcon className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {canEdit && <DropdownMenuItem onSelect={() => setEditOpen(true)}>Edit</DropdownMenuItem>}
              {canFill && isOpen && <DropdownMenuItem onSelect={() => setFillOpen(true)}>Mark filled</DropdownMenuItem>}
              {canClose && isOpen && <DropdownMenuItem onSelect={() => transition('close')}>Close</DropdownMenuItem>}
              {canFill && !isOpen && <DropdownMenuItem onSelect={() => transition('reopen')}>Reopen</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      <div className="line-clamp-4 mb-3 text-sm">
        <MarkdownView html={role.descriptionHtml} />
      </div>

      <div className="flex flex-wrap items-center gap-2 mb-3">
        <span className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-xs">
          {commitmentLabel(role.commitmentHoursPerWeek)}
        </span>
        {role.tags.tech.map((t) => (
          <TagChip key={`tech.${t.slug}`} tag={t} />
        ))}
        {role.tags.topic.map((t) => (
          <TagChip key={`topic.${t.slug}`} tag={t} />
        ))}
        {role.detailsUrl && (
          <a
            href={role.detailsUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs text-primary hover:underline"
            aria-label={`Details: ${role.title}`}
          >
            Details
          </a>
        )}
      </div>

      {role.filledBy.length > 0 && (
        <p className="mb-3 text-xs text-muted-foreground">
          Filled by {role.filledBy.map((p) => p.fullName).join(', ')}
        </p>
      )}

      <div className="flex items-center justify-between gap-3 pt-3 border-t border-border">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {role.postedBy && (
            <>
              <PersonAvatar person={role.postedBy} size={20} />
              <span>{role.postedBy.fullName}</span>
              <span>·</span>
            </>
          )}
          <span>
            posted{' '}
            <time dateTime={role.createdAt} title={formatAbsoluteDate(role.createdAt)}>
              {formatRelativeTime(role.createdAt)}
            </time>
          </span>
        </div>

        {action === 'sign-in' && (
          <Button asChild size="sm" variant="outline">
            <Link to={`/login?return=${encodeURIComponent(`/projects/${slug}`)}`}>Sign in to apply</Link>
          </Button>
        )}
        {action === 'member' && <span className="text-sm text-muted-foreground">Member</span>}
        {action === 'applied' && (
          <Button size="sm" variant="outline" disabled>
            Application sent ✓
          </Button>
        )}
        {action === 'not-taking' && <span className="text-sm text-muted-foreground">Not taking applications</span>}
        {action === 'apply' && (
          <Button size="sm" onClick={() => void apply()} disabled={loadingApply} aria-label={`Apply: ${role.title}`}>
            Apply
          </Button>
        )}
      </div>

      {applyProject && (
        <ApplyDialog
          project={applyProject}
          open
          onOpenChange={(o) => !o && setApplyProject(null)}
          preselectedRoleId={role.id}
          onApplied={() => invalidateNeeds(queryClient, slug)}
        />
      )}
      {fillOpen && (
        <FillRoleModal open={fillOpen} onOpenChange={setFillOpen} projectSlug={slug} roleId={role.id} roleTitle={role.title} />
      )}
      {editOpen && <PostHelpWantedModal open={editOpen} onOpenChange={setEditOpen} projectSlug={slug} role={role} />}
    </article>
  );
}
