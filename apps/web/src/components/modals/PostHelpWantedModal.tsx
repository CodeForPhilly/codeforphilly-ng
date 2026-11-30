import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { MarkdownEditor } from '@/components/MarkdownEditor';
import { TagPicker } from '@/components/TagPicker';
import { api, ApiError, type HelpWantedRoleResponse } from '@/lib/api';
import { invalidateNeeds } from '@/lib/needs';
import { useAuth } from '@/hooks/useAuth';

interface PostHelpWantedModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectSlug: string;
  /** Edit this role instead of posting a new one. */
  role?: HelpWantedRoleResponse;
}

export function PostHelpWantedModal({
  open,
  onOpenChange,
  projectSlug,
  role,
}: PostHelpWantedModalProps) {
  const queryClient = useQueryClient();
  const { person } = useAuth();
  const isStaff =
    person?.accountLevel === 'staff' || person?.accountLevel === 'administrator';

  const [title, setTitle] = useState(role?.title ?? '');
  const [description, setDescription] = useState(role?.description ?? '');
  const [hours, setHours] = useState<string>(role?.commitmentHoursPerWeek != null ? String(role.commitmentHoursPerWeek) : '');
  const [detailsUrl, setDetailsUrl] = useState(role?.detailsUrl ?? '');
  const [tagsTopic, setTagsTopic] = useState<string[]>(role?.tags.topic.map((t) => t.slug) ?? []);
  const [tagsTech, setTagsTech] = useState<string[]>(role?.tags.tech.map((t) => t.slug) ?? []);
  const [submitting, setSubmitting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const reset = () => {
    setTitle('');
    setDescription('');
    setHours('');
    setDetailsUrl('');
    setTagsTopic([]);
    setTagsTech([]);
    setFieldErrors({});
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setFieldErrors({});
    try {
      const input = {
        title: title.trim(),
        description,
        commitmentHoursPerWeek: hours ? Number.parseInt(hours, 10) : null,
        detailsUrl: detailsUrl.trim() === '' ? null : detailsUrl.trim(),
        tags: { topic: tagsTopic, tech: tagsTech },
      };
      if (role) await api.helpWantedRole.update(projectSlug, role.id, input);
      else await api.projects.postHelpWanted(projectSlug, input);
      await invalidateNeeds(queryClient, projectSlug);
      toast.success(role ? 'Need updated' : 'Help-wanted role posted');
      if (!role) reset();
      onOpenChange(false);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.fields) setFieldErrors(err.fields);
        toast.error(err.message);
      } else {
        toast.error("Couldn't post role.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !role) reset(); onOpenChange(o); }}>
      <DialogContent className="max-w-3xl">
        <form onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle>{role ? 'Edit need' : 'Post Help-Wanted Role'}</DialogTitle>
            <DialogDescription>
              Describe a concrete, time-boxed way someone can contribute.
            </DialogDescription>
          </DialogHeader>
          <div className="py-4 space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="hw-title">
                Title <span className="text-destructive">*</span>
              </Label>
              <Input
                id="hw-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={120}
                required
                placeholder="e.g. React developer for admin dashboard"
                aria-invalid={fieldErrors['title'] ? 'true' : 'false'}
                aria-describedby={fieldErrors['title'] ? 'hw-title-error' : undefined}
              />
              {fieldErrors['title'] && (
                <p id="hw-title-error" className="text-xs text-destructive">
                  {fieldErrors['title']}
                </p>
              )}
            </div>
            <MarkdownEditor
              label="Description"
              value={description}
              onChange={setDescription}
              maxLength={4_000}
              error={fieldErrors['description']}
              required
            />
            <div className="space-y-1.5">
              <Label htmlFor="hw-hours">Commitment (hours / week)</Label>
              <Input
                id="hw-hours"
                type="number"
                min={0}
                max={40}
                value={hours}
                onChange={(e) => setHours(e.target.value)}
                placeholder="Leave blank for flexible"
                className="w-40"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="hw-details">Details link</Label>
              <Input
                id="hw-details"
                type="url"
                value={detailsUrl}
                onChange={(e) => setDetailsUrl(e.target.value)}
                placeholder="https://github.com/… (an issue list, a doc)"
                pattern="https://.*"
                aria-invalid={fieldErrors['detailsUrl'] ? 'true' : 'false'}
                aria-describedby="hw-details-help"
              />
              <p id="hw-details-help" className={fieldErrors['detailsUrl'] ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
                {fieldErrors['detailsUrl'] ?? 'Optional. An https link the card shows as "Details".'}
              </p>
            </div>
            <TagPicker
              namespace="topic"
              label="Topic tags"
              value={tagsTopic}
              onChange={setTagsTopic}
              allowCreate={isStaff}
            />
            <TagPicker
              namespace="tech"
              label="Tech tags"
              value={tagsTech}
              onChange={setTagsTech}
              allowCreate={isStaff}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!title.trim() || !description.trim() || submitting}>
              {submitting ? 'Saving…' : role ? 'Save' : 'Post role'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
