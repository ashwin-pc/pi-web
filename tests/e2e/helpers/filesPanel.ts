import type { Page } from "@playwright/test";

export const workspaceRoot = "/workspace";
export const artifactRoot = `${workspaceRoot}/.pi/web/artifacts`;

export type ArtifactFixture = { name: string; entryId?: string };
export type TurnFixture = { ask: string; askEntryId: string; linked: ArtifactFixture[]; working?: ArtifactFixture[] };

function artifact({ name, entryId }: ArtifactFixture, sessionId = "mock-current") {
  return {
    name: name.split("/").at(-1)!, path: `${artifactRoot}/${name}`, url: `/api/session-artifacts/${sessionId}/${name}`, size: 2_048,
    modified: "2026-01-01T00:00:00Z", ...(entryId ? { entryId, at: "2026-01-01T00:00:00Z" } : {}),
  };
}

export const defaultTurns: TurnFixture[] = [
  { ask: "Fix what the critic found", askEntryId: "u2", linked: [{ name: "latest.png", entryId: "a2" }, { name: "report.md", entryId: "a2" }], working: [{ name: "raw.json", entryId: "a2" }] },
  { ask: "Show me the first version", askEntryId: "u1", linked: [{ name: "concept.html", entryId: "a1" }, { name: "walkthrough.webm", entryId: "a1" }, { name: "brief.pdf", entryId: "a1" }] },
];

/** Answers every request of the Files panel, for a session whose folder is `/workspace`. */
export async function routeFiles(page: Page, options: { turns?: TurnFixture[] } = {}) {
  const turns = options.turns ?? defaultTurns;
  const contents: Record<string, string> = {
    [`${workspaceRoot}/README.md`]: "# Test workspace\n",
    [`${workspaceRoot}/src/app.ts`]: "export const answer = 42;\n",
    [`${artifactRoot}/report.md`]: "# Artifact report\n\nA **rendered** project artifact.\n",
    "/etc/hosts": "127.0.0.1 localhost\n",
  };
  const folders: Record<string, Array<[string, "file" | "directory"]>> = {
    "/": [["etc", "directory"], ["workspace", "directory"]],
    "/etc": [["hosts", "file"]],
    [workspaceRoot]: [["dist", "directory"], ["src", "directory"], ["preview.png", "file"], ["README.md", "file"]],
    [`${workspaceRoot}/dist`]: [],
    [`${workspaceRoot}/src`]: [["app.ts", "file"]],
  };
  const pathOf = (url: string) => new URL(url).searchParams.get("path") || workspaceRoot;
  await page.route("**/api/files/artifacts?**", (route) => {
    const folder = new URL(route.request().url()).searchParams.get("scope") === "folder";
    return route.fulfill({ json: folder
      ? { ok: true, scope: "folder", sessions: [
          { sessionId: "mock-current", title: "Current mock session", at: "2026-01-02T00:00:00Z", linked: turns.flatMap((turn) => turn.linked).map((file) => artifact(file)) },
          { sessionId: "mock-older", title: "Older mock session", at: "2026-01-01T00:00:00Z", linked: [artifact({ name: "older.png", entryId: "old-a1" }, "mock-older")] },
        ], unlinked: [artifact({ name: "loose.txt" })], unlinkedTotal: 1 }
      : { ok: true, scope: "session", sessionId: "mock-current", cwd: workspaceRoot, turns: turns.map((turn) => ({ ask: turn.ask, askEntryId: turn.askEntryId, at: "2026-01-01T00:00:00Z", linked: turn.linked.map((file) => artifact(file)), working: (turn.working || []).map((file) => artifact(file)) })) } });
  });
  await page.route("**/api/files/tree?**", (route) => {
    const path = pathOf(route.request().url());
    const entries = folders[path];
    return entries
      ? route.fulfill({ json: { ok: true, path, entries: entries.map(([name, kind]) => ({ name, kind, path: `${path === "/" ? "" : path}/${name}` })) } })
      : route.fulfill({ status: 404, json: { ok: false, error: "File not found" } });
  });
  await page.route("**/api/files/git?**", (route) => {
    const path = pathOf(route.request().url());
    return route.fulfill({ json: path.startsWith(workspaceRoot)
      ? { ok: true, path, repo: { root: workspaceRoot, branch: "main", ahead: 0, behind: 0 }, files: [{ path: "src/app.ts", indexStatus: " ", worktreeStatus: "M", label: "modified", staged: false }], ignored: path === workspaceRoot ? ["dist"] : [], repositories: {} }
      : { ok: true, path, files: [], ignored: [], repositories: path === "/" ? { workspace: "main" } : {} } });
  });
  await page.route("**/api/files/find?**", (route) => {
    const query = new URL(route.request().url()).searchParams.get("q") || "";
    const entries = Object.keys(contents).filter((path) => path.startsWith(workspaceRoot) && path.split("/").at(-1)!.includes(query)).map((path) => ({ name: path.split("/").at(-1)!, path, kind: "file" }));
    return route.fulfill({ json: { ok: true, path: pathOf(route.request().url()), entries, complete: true } });
  });
  await page.route("**/api/files/read?**", (route) => {
    const path = pathOf(route.request().url());
    const content = contents[path];
    return content === undefined ? route.fulfill({ status: 404, json: { ok: false, error: "File not found" } })
      : route.fulfill({ json: { ok: true, path, content, size: content.length, revision: "r1", language: path.endsWith(".md") ? "markdown" : "text", readOnly: !path.startsWith(workspaceRoot) } });
  });
  const picture = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#171923"/><circle cx="160" cy="90" r="48" fill="#e2b15f"/></svg>';
  await page.route("**/api/files/raw?**", (route) => route.fulfill({ contentType: "image/svg+xml", body: picture }));
  await page.route(/\/api\/(?:session-)?artifacts\//, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith(".html")) return route.fulfill({ contentType: "text/html", body: '<!doctype html><button id="interactive">Ready</button><script>interactive.onclick=()=>interactive.textContent="Clicked"</script>' });
    if (path.endsWith(".webm")) return route.fulfill({ contentType: "video/webm", body: Buffer.from([]) });
    if (path.endsWith(".pdf")) return route.fulfill({ contentType: "application/pdf", body: Buffer.from("%PDF-1.4\n%%EOF") });
    if (path.endsWith(".md")) return route.fulfill({ contentType: "text/markdown", body: contents[`${artifactRoot}/report.md`] });
    return route.fulfill({ contentType: "image/svg+xml", body: picture });
  });
  return { contents, folders };
}

export async function openFiles(page: Page) {
  await page.locator("#filesButton").evaluate((button: HTMLButtonElement) => button.click());
}

/** True while the list and the viewer take turns, as on a phone. */
export async function isStacked(page: Page) {
  return await page.locator("#filesPanel").getAttribute("data-files-layout") === "stacked";
}

/** Leaves the viewer: back to where it was opened from on a small screen, and by closing the panel next to the conversation. */
export async function leaveViewer(page: Page) {
  if (await isStacked(page)) await page.locator("#artifactBrowserPreviewBack").click();
  else await page.locator("#filesCloseButton").click();
}

/** Opens a file of the real artifacts folder by browsing to it. */
export async function browseToArtifact(page: Page, name: string) {
  await page.locator("#filesBrowseLens").click();
  for (const step of [".pi", ".pi/web", ".pi/web/artifacts", `.pi/web/artifacts/${name}`]) await page.locator(`#filesTree [data-path$="/${step}"]`).click();
}
