import { useEffect, useRef, useState } from "react";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { createAuthClient } from "better-auth/react";
import { HttpFault, workspaceIdentity } from "../server/records";
import { clearPrivateQueryState, workspaceProjectsQueryKey, type WorkspaceIdentity } from "../private-query-state";

const auth = createAuthClient();
const getWorkspaceIdentity = createServerFn({ method: "GET" }).handler(async () => {
  try {
    return await workspaceIdentity(getRequest());
  } catch (error) {
    if (error instanceof HttpFault && error.status === 401) return null;
    throw error;
  }
});
type SessionView = { principalId: string; partitionId: string; records: Array<{ id: string; value: string; version: number }> };

async function requestRecords(): Promise<SessionView> {
  const response = await fetch("/api/records", { credentials: "same-origin", cache: "no-store" });
  if (!response.ok) throw new Error(response.status === 401 ? "Sign in to open your projects." : "Projects could not be loaded.");
  return response.json() as Promise<SessionView>;
}

export const Route = createFileRoute("/")({
  loader: () => getWorkspaceIdentity(),
  component: ProjectsPage,
});

function ProjectsPage() {
  const queryClient = useQueryClient();
  const router = useRouter();
  const identity = Route.useLoaderData();
  const previousIdentity = useRef<WorkspaceIdentity | null | undefined>(undefined);
  useEffect(() => {
    const previous = previousIdentity.current;
    const current = identity ?? null;
    previousIdentity.current = current;
    if (previous !== undefined && (previous?.principalId !== current?.principalId || previous?.partitionId !== current?.partitionId)) {
      void clearPrivateQueryState(queryClient, previous).then(() => router.invalidate());
    }
  }, [identity?.principalId, identity?.partitionId, queryClient, router]);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [notice, setNotice] = useState("");
  const projects = useQuery({
    queryKey: workspaceProjectsQueryKey(identity ?? null),
    queryFn: requestRecords,
    enabled: Boolean(identity),
  });
  const save = useMutation({
    mutationKey: workspaceProjectsQueryKey(identity ?? null),
    mutationFn: async (entry: { id: string; value: string; version: number }) => {
      const response = await fetch(`/api/records/${encodeURIComponent(entry.id)}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: entry.value, version: entry.version }),
      });
      if (!response.ok) throw new Error(response.status === 409 ? "Project changed or access was revoked. Reload before editing." : "Save was denied.");
      return response.json();
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["private", "projects"] }),
  });

  async function signIn(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = await auth.signIn.email({ email, password });
    setNotice(result.error ? "Sign-in failed. Check the details and try again." : "Signed in.");
    if (!result.error) {
      await clearPrivateQueryState(queryClient);
      await router.invalidate();
    }
  }

  async function signUp(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = await auth.signUp.email({ name, email, password });
    setNotice(result.error ? "Account creation failed." : "Account created and signed in.");
    if (!result.error) {
      await clearPrivateQueryState(queryClient);
      await router.invalidate();
    }
  }

  async function signOut() {
    await auth.signOut();
    await clearPrivateQueryState(queryClient);
    await router.invalidate();
    setNotice("Signed out. Private project data was cleared.");
  }

  const record = projects.data?.records[0];
  return (
    <main className="page-shell">
      <header className="masthead">
        <a className="wordmark" href="/" aria-label="Mizan Projects home"><span className="mark">M</span><span>mizan<span className="wordmark-light"> / projects</span></span></a>
        <span className="status-label"><i /> private workspace</span>
      </header>
      <section className="hero">
        <p className="eyebrow">A small place for work that matters</p>
        <h1>Projects,<br /><em>kept in bounds.</em></h1>
        <p className="intro">Sign in to see your project notes. Each request checks your session and current Mizan permissions on the server.</p>
      </section>
      <section className="workspace" aria-label="Project workspace">
        <div className="workspace-heading"><div><p className="eyebrow">Workspace</p><h2>Your projects</h2></div><span className="workspace-index">01 / PRIVATE</span></div>
        {projects.data ? <div className="project-card">
          <div className="card-top"><span className="project-number">PROJECT 001</span><span className="partition-tag">{projects.data.partitionId}</span></div>
          {record ? <ProjectEditor key={record.id} record={record} onSave={(value) => save.mutate({ ...record, value })} busy={save.isPending} /> : <p className="empty-state">No project is assigned to this account.</p>}
          <p className="identity-line">Signed in as <b>{projects.data.principalId}</b></p>
        </div> : <div className="access-panel">
          <p className="access-title">Sign in to continue</p>
          <form className="auth-form" onSubmit={signIn}>
            <label>Email<input type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} required /></label>
            <label>Password<input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required minLength={8} /></label>
            <button className="primary-button" type="submit">Sign in <span aria-hidden="true">↗</span></button>
          </form>
          <details className="signup-details"><summary>Create an account for local fixture setup</summary>
            <p>Local acceptance only. Account creation does not grant project access; the local provisioning CLI must assign membership and permissions.</p>
            <form className="auth-form" onSubmit={signUp}>
              <label>Name<input value={name} onChange={(event) => setName(event.target.value)} required /></label>
              <button className="secondary-button" type="submit">Create account</button>
            </form>
          </details>
        </div>}
        {projects.isError && <p role="status" className="notice">{projects.error.message}</p>}
        {save.isError && <p role="alert" className="notice">{save.error.message}</p>}
        {notice && <p role="status" className="notice">{notice}</p>}
        {projects.data && <button className="quiet-button" type="button" onClick={signOut}>Sign out <span aria-hidden="true">↗</span></button>}
      </section>
      <footer><span>Authentication by Better Auth</span><span>Authorization by Mizan</span><span>Storage by D1</span></footer>
    </main>
  );
}

function ProjectEditor(props: { record: { id: string; value: string; version: number }; onSave: (value: string) => void; busy: boolean }) {
  const [value, setValue] = useState(props.record.value);
  return <form className="editor" onSubmit={(event) => { event.preventDefault(); props.onSave(value); }}>
    <label htmlFor="project-note">Project note</label>
    <textarea id="project-note" value={value} onChange={(event) => setValue(event.target.value)} maxLength={240} rows={4} />
    <div className="editor-footer"><span>Version {props.record.version}</span><button className="primary-button" disabled={props.busy || value === props.record.value} type="submit">{props.busy ? "Saving…" : "Save note"}</button></div>
  </form>;
}
