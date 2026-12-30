import { QueryClient } from "@tanstack/react-query";

export type WorkspaceIdentity = { principalId: string; partitionId: string };

const privateQueryPrefix = ["private"] as const;

export function createRequestQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { staleTime: 0, retry: false, refetchOnWindowFocus: true },
      mutations: { retry: false },
    },
  });
}

export function workspaceProjectsQueryKey(identity: WorkspaceIdentity | null) {
  return [
    ...privateQueryPrefix,
    "projects",
    identity?.principalId ?? "anonymous",
    identity?.partitionId ?? "unassigned",
  ] as const;
}

export async function clearPrivateQueryState(queryClient: QueryClient, previousIdentity?: WorkspaceIdentity | null): Promise<void> {
  const previousKey = workspaceProjectsQueryKey(previousIdentity ?? null);
  const matches = (key: readonly unknown[] | undefined) => key?.[0] === privateQueryPrefix[0]
    && (previousIdentity === undefined || (key[2] === previousKey[2] && key[3] === previousKey[3]));
  await queryClient.cancelQueries({ predicate: (query) => matches(query.queryKey) });
  queryClient.removeQueries({ predicate: (query) => matches(query.queryKey) });
  const mutations = queryClient.getMutationCache();
  for (const mutation of mutations.getAll()) {
    if (matches(mutation.options.mutationKey)) mutations.remove(mutation);
  }
}
