/**
 * Mark a need filled (specs/behaviors/help-wanted-roles.md → Lifecycle):
 * pick the project's members who filled it, none or several, and optionally
 * keep it open for more. Filling never adds anyone to the project: a
 * non-member joins through an application, whose accept can mark the need
 * filled in the same step.
 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { api, ApiError } from '@/lib/api';
import { invalidateNeeds } from '@/lib/needs';

interface FillRoleModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectSlug: string;
  roleId: string;
  roleTitle: string;
}

export function FillRoleModal({ open, onOpenChange, projectSlug, roleId, roleTitle }: FillRoleModalProps) {
  const queryClient = useQueryClient();
  const projectQ = useQuery({ queryKey: ['project', projectSlug], queryFn: () => api.projects.get(projectSlug), enabled: open });
  const members = (projectQ.data?.data.memberships ?? []).filter((m) => m.person.slug !== null && !m.person.deactivated);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [keepOpen, setKeepOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const toggle = (slug: string, on: boolean) =>
    setPicked((s) => {
      const next = new Set(s);
      if (on) next.add(slug);
      else next.delete(slug);
      return next;
    });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await api.helpWantedRole.fill(projectSlug, roleId, { filledBySlugs: [...picked], keepOpen });
      await invalidateNeeds(queryClient, projectSlug);
      toast.success(keepOpen ? `Recorded who filled "${roleTitle}"` : `Marked "${roleTitle}" as filled`);
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'Failed to mark filled');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle>Mark need filled</DialogTitle>
            <DialogDescription>
              Who filled <strong>{roleTitle}</strong>? Pick from the project's members. Someone not on the
              project joins by applying first.
            </DialogDescription>
          </DialogHeader>
          <div className="py-4 space-y-4">
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Filled by (optional)</legend>
              {projectQ.isLoading ? (
                <p className="text-sm text-muted-foreground">Loading members…</p>
              ) : members.length === 0 ? (
                <p className="text-sm text-muted-foreground">No members to pick.</p>
              ) : (
                <div className="max-h-56 space-y-2 overflow-y-auto">
                  {members.map((m) => (
                    <div key={m.id} className="flex items-center gap-2">
                      <Checkbox
                        id={`fill-${m.person.slug}`}
                        checked={picked.has(m.person.slug!)}
                        onCheckedChange={(v) => toggle(m.person.slug!, v === true)}
                      />
                      <Label htmlFor={`fill-${m.person.slug}`}>{m.person.fullName}</Label>
                    </div>
                  ))}
                </div>
              )}
            </fieldset>
            <div className="flex items-center gap-2">
              <Checkbox id="fill-keep-open" checked={keepOpen} onCheckedChange={(v) => setKeepOpen(v === true)} />
              <Label htmlFor="fill-keep-open">Keep open for more people</Label>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting || (keepOpen && picked.size === 0)}>
              {submitting ? 'Saving…' : keepOpen ? 'Record' : 'Mark filled'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
