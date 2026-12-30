import assert from "node:assert/strict";
import test from "node:test";
import {
  clearPrivateQueryState,
  createRequestQueryClient,
  workspaceProjectsQueryKey,
} from "../src/private-query-state.ts";

const alice = { principalId: "alice", partitionId: "north" };
const bob = { principalId: "bob", partitionId: "north" };
const aliceSouth = { principalId: "alice", partitionId: "south" };

test("request clients keep simultaneous identities' cached responses separate", async () => {
  const firstRequest = createRequestQueryClient();
  const secondRequest = createRequestQueryClient();
  const key = workspaceProjectsQueryKey(alice);

  const [first, second] = await Promise.all([
    firstRequest.fetchQuery({ queryKey: key, queryFn: async () => ({ principalId: "alice" }) }),
    secondRequest.fetchQuery({ queryKey: key, queryFn: async () => ({ principalId: "bob" }) }),
  ]);

  assert.deepEqual(first, { principalId: "alice" });
  assert.deepEqual(second, { principalId: "bob" });
  assert.deepEqual(firstRequest.getQueryData(key), { principalId: "alice" });
  assert.deepEqual(secondRequest.getQueryData(key), { principalId: "bob" });
});

test("private project keys separate principals and host partitions", () => {
  assert.notDeepEqual(workspaceProjectsQueryKey(alice), workspaceProjectsQueryKey(bob));
  assert.notDeepEqual(workspaceProjectsQueryKey(alice), workspaceProjectsQueryKey(aliceSouth));
  assert.deepEqual(workspaceProjectsQueryKey(null), ["private", "projects", "anonymous", "unassigned"]);
});

test("identity change and sign-out clear private queries and mutations", async () => {
  const queryClient = createRequestQueryClient();
  const aliceKey = workspaceProjectsQueryKey(alice);
  const bobKey = workspaceProjectsQueryKey(bob);
  queryClient.setQueryData(aliceKey, { principalId: "alice", value: "private A" });
  queryClient.setQueryData(["public", "status"], { ready: true });
  queryClient.getMutationCache().build(queryClient, {
    mutationKey: aliceKey,
    mutationFn: async () => undefined,
  });

  await clearPrivateQueryState(queryClient);

  assert.equal(queryClient.getQueryData(aliceKey), undefined);
  assert.deepEqual(queryClient.getQueryData(["public", "status"]), { ready: true });
  assert.equal(queryClient.getMutationCache().getAll().length, 0);
  assert.equal(queryClient.getQueryData(bobKey), undefined);
});

test("identity-change cleanup preserves the next identity's in-flight query", async () => {
  const queryClient = createRequestQueryClient();
  const aliceKey = workspaceProjectsQueryKey(alice);
  const bobKey = workspaceProjectsQueryKey(bob);
  queryClient.setQueryData(aliceKey, { value: "old private response" });
  let finishFetch;
  let cancelled = false;
  const pending = queryClient.fetchQuery({
    queryKey: bobKey,
    queryFn: () => new Promise((resolve) => { finishFetch = resolve; }),
  }).catch(() => { cancelled = true; });
  await new Promise((resolve) => setImmediate(resolve));
  await clearPrivateQueryState(queryClient, alice);
  finishFetch({ value: "new private response" });
  await pending;
  assert.equal(cancelled, false);
  assert.equal(queryClient.getQueryData(aliceKey), undefined);
  assert.deepEqual(queryClient.getQueryData(bobKey), { value: "new private response" });
});

test("a late fetch from the prior identity cannot restore removed private data", async () => {
  const queryClient = createRequestQueryClient();
  const aliceKey = workspaceProjectsQueryKey(alice);
  let finishFetch;
  const request = queryClient.fetchQuery({
    queryKey: aliceKey,
    queryFn: () => new Promise((resolve) => { finishFetch = resolve; }),
  }).catch(() => undefined);

  await new Promise((resolve) => setImmediate(resolve));
  await clearPrivateQueryState(queryClient);
  finishFetch({ principalId: "alice", value: "late private response" });
  await request;

  assert.equal(queryClient.getQueryData(aliceKey), undefined);
});
