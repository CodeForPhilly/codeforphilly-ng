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
import { api, ApiError, type ProjectDetail } from '@/lib/api';
import { PersonAvatar } from '@/components/PersonAvatar';

interface ManageMembersModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  project: ProjectDetail;
}

export const LAST_ADMIN_WARNING =
  'This leaves the project with no active admin. Nobody will be able to accept applications or manage members until site staff add one. Continue?';

/**
 * Run a change; if the API says it would leave no active admin
 * (`409 last_admin`), ask once and resend with the confirmation.
 */
export async function withLastAdminConfirm(run: (confirmLastAdmin: boolean) => Promise<unknown>): Promise<boolean> {
  try {
    await run(false);
    return true;
  } catch (err) {
    if (err instanceof ApiError && err.code === 'last_admin') {
      if (!window.confirm(LAST_ADMIN_WARNING)) return false;
      await run(true);
      return true;
    }
    throw err;
  }
}

export function ManageMembersModal({ open, onOpenChange, project }: ManageMembersModalProps) {
  const queryClient = useQueryClient();
  const [busySlug, setBusySlug] = useState<string | null>(null);
  const [editingRole, setEditingRole] = useState<Record<string, string>>({});

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ['project', project.slug] });

  const act = async (rowKey: string, run: () => Promise<boolean>, success: string, failure: string) => {
    setBusySlug(rowKey);
    try {
      if (await run()) {
        toast.success(success);
        await refresh();
      }
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : failure);
    } finally {
      setBusySlug(null);
    }
  };

  const handleRemove = (personSlug: string, name: string, rowKey: string) => {
    if (!window.confirm(`Remove ${name} from this project? They won't be left following it.`)) return;
    void act(
      rowKey,
      () => withLastAdminConfirm((confirmLastAdmin) => api.projects.removeMember(project.slug, personSlug, { confirmLastAdmin })),
      `Removed ${name}`,
      'Remove failed',
    );
  };

  const handleAdmin = (personSlug: string, name: string, rowKey: string, isAdmin: boolean) => {
    void act(
      rowKey,
      () =>
        withLastAdminConfirm((confirmLastAdmin) =>
          api.projects.updateMember(project.slug, personSlug, { isAdmin, confirmLastAdmin }),
        ),
      isAdmin ? `${name} is now an admin` : `${name} is no longer an admin`,
      'Update failed',
    );
  };

  const handleSaveRole = (rowKey: string, personSlug: string) => {
    const role = editingRole[rowKey];
    if (role === undefined) return;
    void act(
      rowKey,
      async () => {
        await api.projects.updateMember(project.slug, personSlug, { role: role.trim() || null });
        setEditingRole((m) => {
          const next = { ...m };
          delete next[rowKey];
          return next;
        });
        return true;
      },
      'Role updated',
      'Update failed',
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Manage Members</DialogTitle>
          <DialogDescription>
            Edit roles, make or remove admins, or remove members. A project can have any number of admins.
          </DialogDescription>
        </DialogHeader>
        <div className="py-4">
          <ul className="divide-y divide-border">
            {project.memberships.map((m) => {
              // Use membership ID as the stable row key.
              // person.slug may be null for deactivated members (placeholder shape).
              const rowKey = m.id;
              const personSlug = m.person.slug;
              const name = m.person.fullName;
              const isEditingThisRow = editingRole[rowKey] !== undefined;
              return (
                <li key={m.id} className="py-3 flex items-center gap-3">
                  <PersonAvatar person={m.person} size={32} asLink={false} />
                  <div className="flex-1 min-w-0">
                    <div className="font-medium truncate">{name}</div>
                    {isEditingThisRow ? (
                      <Input
                        value={editingRole[rowKey] ?? ''}
                        onChange={(e) =>
                          setEditingRole((r) => ({ ...r, [rowKey]: e.target.value }))
                        }
                        placeholder="Role"
                        aria-label="Role"
                        maxLength={80}
                        className="h-7 mt-1 text-xs"
                      />
                    ) : (
                      <div className="text-xs text-muted-foreground">
                        {m.role ?? <em>No role</em>}
                        {m.isAdmin && (
                          <span className="ml-2 inline-flex items-center rounded-full bg-primary/15 text-primary px-1.5 py-0.5">
                            Admin
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-1 flex-wrap justify-end">
                    {/* A deactivated member: the public no longer sees them; admins
                        see who it is and may only remove the record. */}
                    {m.person.deactivated || !personSlug ? (
                      <>
                        <span className="text-xs rounded-full bg-muted px-1.5 py-0.5 text-muted-foreground">Deactivated</span>
                        {personSlug && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            aria-label={`Remove ${name}`}
                            onClick={() => handleRemove(personSlug, name, rowKey)}
                            disabled={busySlug === rowKey}
                            className="text-destructive hover:text-destructive"
                          >
                            Remove
                          </Button>
                        )}
                      </>
                    ) : isEditingThisRow ? (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => handleSaveRole(rowKey, personSlug)}
                          disabled={busySlug === rowKey}
                        >
                          Save
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            setEditingRole((r) => {
                              const next = { ...r };
                              delete next[rowKey];
                              return next;
                            })
                          }
                        >
                          Cancel
                        </Button>
                      </>
                    ) : (
                      <>
                        {/* Every row's buttons read identically out of
                            context, so each name carries its member. The
                            visible text stays a substring (SC 2.5.3). */}
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          aria-label={`Edit role for ${name}`}
                          onClick={() =>
                            setEditingRole((r) => ({ ...r, [rowKey]: m.role ?? '' }))
                          }
                        >
                          Edit role
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          aria-label={m.isAdmin ? `Remove admin: ${name}` : `Make admin: ${name}`}
                          onClick={() => handleAdmin(personSlug, name, rowKey, !m.isAdmin)}
                          disabled={busySlug === rowKey}
                        >
                          {m.isAdmin ? 'Remove admin' : 'Make admin'}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          aria-label={`Remove ${name}`}
                          onClick={() => handleRemove(personSlug, name, rowKey)}
                          disabled={busySlug === rowKey}
                          className="text-destructive hover:text-destructive"
                        >
                          Remove
                        </Button>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
        <DialogFooter>
          <Button type="button" onClick={() => onOpenChange(false)}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
