import type { QueryClient } from '@tanstack/react-query';

/** Every query a change to a project's needs shows up in. */
export async function invalidateNeeds(queryClient: QueryClient, projectSlug: string): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['project', projectSlug] }),
    queryClient.invalidateQueries({ queryKey: ['project-help-wanted', projectSlug] }),
    queryClient.invalidateQueries({ queryKey: ['help-wanted-index'] }),
    queryClient.invalidateQueries({ queryKey: ['help-wanted'] }),
  ]);
}
