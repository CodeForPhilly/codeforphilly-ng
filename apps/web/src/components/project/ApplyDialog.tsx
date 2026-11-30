/**
 * The apply form (specs/screens/project-detail.md → Actions, "Apply to
 * join"): the project's open needs as checkboxes, one pre-ticked when opened
 * from a need card, and an offer that is required when no need is ticked.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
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
import { api, ApiError, type ProjectDetail } from '@/lib/api';
import { formatAbsoluteDate } from '@/lib/time';

const OFFER_MAX = 1500;

interface ApplyDialogProps {
  project: ProjectDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** A need ticked when the form opens (from a need card's Apply). */
  preselectedRoleId?: string | null;
  onApplied: () => Promise<unknown>;
}

export function ApplyDialog({ project, open, onOpenChange, preselectedRoleId, onApplied }: ApplyDialogProps) {
  // Mounted fresh each time it opens (the parent keys it), so initial state is enough.
  const [picked, setPicked] = useState<Set<string>>(() => new Set(preselectedRoleId ? [preselectedRoleId] : []));
  const [offer, setOffer] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const needs = project.openHelpWantedRoles;
  const offerRequired = picked.size === 0;
  const canSubmit = !busy && offer.length <= OFFER_MAX && (!offerRequired || offer.trim() !== '');

  const toggle = (id: string, on: boolean) =>
    setPicked((s) => {
      const next = new Set(s);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.projects.apply(project.slug, { roleIds: [...picked], offer: offer.trim() === '' ? null : offer });
      onOpenChange(false);
      await onApplied();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'reapply_too_soon' && typeof err.details?.['reapplyAfter'] === 'string') {
        setError(`You can apply to this project again on ${formatAbsoluteDate(err.details['reapplyAfter'])}.`);
      } else if (err instanceof ApiError && err.code === 'rate_limited') {
        setError('You have reached the limit on applications for now (three open at once, five a day). Try again later.');
      } else {
        setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>Apply to join {project.title}</DialogTitle>
            <DialogDescription>
              Pick the needs you'd like to fill, tell the admins what you'd like to help with, or both.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            {needs.length > 0 && (
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">Open needs</legend>
                {needs.map((n) => (
                  <div key={n.id} className="flex items-center gap-2">
                    <Checkbox
                      id={`need-${n.id}`}
                      checked={picked.has(n.id)}
                      onCheckedChange={(v) => toggle(n.id, v === true)}
                    />
                    <Label htmlFor={`need-${n.id}`}>{n.title}</Label>
                  </div>
                ))}
              </fieldset>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="apply-offer">
                Tell the admins what you'd like to help with
                {offerRequired && <span className="text-destructive"> *</span>}
              </Label>
              <Textarea
                id="apply-offer"
                value={offer}
                onChange={(e) => setOffer(e.target.value)}
                maxLength={OFFER_MAX}
                rows={5}
                required={offerRequired}
                aria-describedby="apply-offer-note"
              />
              <p id="apply-offer-note" className="text-xs text-muted-foreground">
                This project's admins and site staff see your application. {offer.length}/{OFFER_MAX}
              </p>
            </div>
            {error && (
              <p className="text-sm text-destructive" role="alert">
                {error}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {busy ? 'Sending…' : 'Send application'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
