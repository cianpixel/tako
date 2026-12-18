import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Project } from '../api/client';

/** One startup scan per host, independent of sidebar mounting and visibility. */
export function useStartupWorktreeRefresh(projects: readonly Project[], scope: string, enabled: boolean) {
  const client = useQueryClient();
  const refresh = useQuery({
    queryKey: ['startup-worktree-refresh', scope],
    enabled,
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
    queryFn: async ({ signal }) => {
      const snapshot = [...projects];
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(8, snapshot.length) }, async () => {
        while (!signal.aborted && next < snapshot.length) {
          const project = snapshot[next++];
          try {
            await client.fetchQuery({ queryKey: ['worktrees', project.id], queryFn: () => api.listWorktrees(project.id), staleTime: 15_000 });
          } catch (error) {
            // As in Orca, a failed project settles without discarding its cached rows.
            console.warn(`Startup worktree refresh failed for ${project.id}:`, error);
          }
        }
      }));
      return true;
    },
  });
  return refresh.isSuccess || refresh.isError;
}
