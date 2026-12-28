import { openAllLaneOverview } from "./helpers/sessionOverview.js";
import { expect, test } from "@playwright/test";
import { ensurePreviewArtifact } from "./helpers/artifacts.js";
import { seedSessionUiState } from "./helpers/sessionUiState.js";
import { openLauncherAction } from "./helpers/actionLauncher.js";
import { openSessionDrawerFooterAction } from "./helpers/sessionDrawer.js";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const visualArtifactRoot = ".pi/web/artifacts";


async function sendPrompt(page: import("@playwright/test").Page, prompt: string) {
  await page.locator("#prompt").fill(prompt);
  await page.locator("#primaryButton").click();
}

async function scrollMessagesToBottom(page: import("@playwright/test").Page) {
  await page.evaluate(() => {
    const messages = document.querySelector("#messages");
    if (messages) messages.scrollTop = messages.scrollHeight;
  });
}

async function expectStillwater(page: import("@playwright/test").Page) {
  // The artwork and native avatar load independently of transcript hydration.
  const land = page.locator("#sessionScene .swLand");
  await expect(land).toBeVisible();
  // A canvas painted with only stars, before the landscape finishes loading,
  // has the right size but transparent water. Never accept it as a baseline.
  expect(await land.evaluate((canvas: HTMLCanvasElement) =>
    canvas.getContext("2d")!.getImageData(canvas.width / 2, canvas.height * .75, 1, 1).data[3],
  )).toBe(255);
  await expect(page.locator("#sessionScene .swLight")).toBeVisible();
  await expect(page.locator("#stillwaterLake")).toBeHidden();
}

async function startEmptySession(page: import("@playwright/test").Page) {
  await page.locator("#sessionButton").click();
  const created = page.waitForResponse((response) => response.url().endsWith("/api/sessions/new") && response.request().method() === "POST");
  await page.locator("#sessionNewButton").click();
  const response = await created;
  expect(response.ok()).toBe(true);
  const { sessionId } = await response.json();
  await expect(page).toHaveURL((url) => url.searchParams.get("sessionId") === sessionId);
  // The title and transcript can settle before the models/settings refresh
  // finishes. Wait for the whole operation (including drawer focus restoration)
  // before opening the rename input, or the late drawer close can blur it.
  await expect(page.locator("#sessionNewButton")).toBeEnabled();
  await expect(page.locator("#emptyCwdChooser")).toBeVisible();
  await expect(page.locator("#statusTitle")).toHaveText("New session");
  if (await page.locator("#sessionDrawer").isVisible()) {
    await page.locator("#sessionCloseButton").evaluate((button: HTMLButtonElement) => button.click());
  }
  await expectStillwater(page);
  return sessionId as string;
}

async function seedSessionShowcaseState(page: import("@playwright/test").Page, currentSessionId = "mock-current", currentLabel = "Launch roadmap") {
  for (const [sessionId, name] of [[currentSessionId, currentLabel], ["mock-older", "Customer evidence"], ["mock-release", "Release handoff"], ["mock-git", "Reference implementation"]] as const) {
    await page.request.post("/api/session/name", { data: { sessionId, name } });
  }
  await seedSessionUiState(page, {
    lanes: [
      { sessionId: currentSessionId, lane: "pinned", since: "2026-01-04T00:00:00.000Z" },
      { sessionId: "mock-older", lane: "pinned", since: "2026-01-03T00:00:00.000Z" },
      { sessionId: "mock-release", lane: "parked", since: "2026-01-02T00:00:00.000Z" },
      { sessionId: "mock-git", lane: "bookmarks", since: "2026-01-01T00:00:00.000Z" },
    ],
    sessionNotes: [
      { sessionId: currentSessionId, note: "Active implementation work", updatedAt: "2026-01-04T00:00:00.000Z" },
      { sessionId: "mock-release", note: "Resume after the next release", updatedAt: "2026-01-02T00:00:00.000Z" },
      { sessionId: "mock-git", note: "Reference implementation", updatedAt: "2026-01-01T00:00:00.000Z" },
    ],
    sessionMarkers: [
      { sessionId: currentSessionId, color: "blue", updatedAt: "2026-01-01T00:00:00.000Z" },
      { sessionId: "mock-older", color: "green", updatedAt: "2026-01-01T00:00:00.000Z" },
      { sessionId: "mock-release", color: "purple", updatedAt: "2026-01-01T00:00:00.000Z" },
      { sessionId: "mock-git", color: "yellow", updatedAt: "2026-01-01T00:00:00.000Z" },
    ],
    selectedMarkerColor: "green",
  });
}

async function prepareWebsiteWorkStory(page: import("@playwright/test").Page, projectName: string) {
  await page.setViewportSize(projectName === "desktop" ? { width: 1440, height: 1000 } : { width: 390, height: 844 });
  await page.request.post("/api/mock/reset", { data: { websiteWorkflowExtension: true } });
  const defaultModel = { provider: "mock", id: "model", name: "Default test model", reasoning: true, contextWindow: 128000, maxTokens: 4096 };
  const marketingModel = { provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4", reasoning: true, contextWindow: 200000, maxTokens: 8192 };
  let selectedModel = defaultModel;
  await page.route("**/api/models**", (route) => route.fulfill({ json: {
    ok: true, cwd: "/workspace/launch-plan", current: selectedModel, thinkingLevel: "medium", thinkingLevels: ["off", "low", "medium", "high"], models: [defaultModel, marketingModel],
  } }));
  await page.route(/\/api\/model(?:\?.*)?$/, (route) => {
    selectedModel = marketingModel;
    return route.fulfill({ json: {
      ok: true, sessionId: "website-launch", cwd: "/workspace/launch-plan", model: marketingModel, thinkingLevel: "medium", thinkingLevels: ["off", "low", "medium", "high"],
    } });
  });
  await page.route(/\/api\/(?:artifacts\/|session-artifacts\/[^/]+\/)launch-brief\.html(?:\?.*)?$/, (route) => route.fulfill({
    contentType: "text/html; charset=utf-8",
    body: `<!doctype html><style>*{box-sizing:border-box}body{margin:0;min-height:100vh;padding:28px;background:#0d1015;color:#f6f2e8;font:15px system-ui}.brief{max-width:760px;margin:auto}.eyebrow{color:#e2b15f;font-size:11px;font-weight:750;letter-spacing:.16em;text-transform:uppercase}h1{margin:8px 0 6px;font-size:34px;line-height:1.05}p{margin:0;color:#aeb4bf;line-height:1.5}.signal{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:24px 0}.card{min-height:112px;padding:15px;border:1px solid #343a45;border-radius:14px;background:#161a21}.card strong{display:block;margin-bottom:9px;color:#e2b15f;font-size:24px}.card span{color:#c8cdd5;font-size:12px;line-height:1.4}.direction{padding:17px;border-left:3px solid #e2b15f;border-radius:4px 14px 14px 4px;background:#191a1c}.direction b{display:block;margin-bottom:5px}@media(max-width:520px){body{padding:20px}.signal{grid-template-columns:1fr 1fr}.signal .card:last-child{grid-column:1/-1}h1{font-size:29px}}</style><main class="brief"><div class="eyebrow">Spring launch · research brief</div><h1>Make every handoff feel effortless.</h1><p>A launch direction grounded in 14 customer conversations and six market notes.</p><section class="signal"><div class="card"><strong>11/14</strong><span>called team handoffs their biggest source of delay</span></div><div class="card"><strong>3×</strong><span>more confidence when progress stayed visible</span></div><div class="card"><strong>1</strong><span>clear promise across the launch story</span></div></section><section class="direction"><b>Recommended direction</b><p>Lead with faster handoffs. Prove it with customer evidence. End with one simple next step.</p></section></main>`,
  }));

  await page.goto("/");
  await expect(page.locator("#prompt")).toBeVisible();
  await page.locator("#statusTitle").click();
  await page.locator("#statusTitle input").fill("Launch brief from customer research");
  await page.locator("#statusTitle input").press("Enter");
  await expect(page.locator("#statusTitle")).toHaveText("Launch brief from customer research");
  const state = await (await page.request.get("/api/state")).json();
  const sessionId = state.sessionId as string;
  await page.request.post("/api/session/name", { data: { sessionId: "mock-older", name: "Customer evidence library" } });
  await seedSessionUiState(page, {
    lanes: [
      { sessionId, lane: "pinned", since: "2026-05-07T08:00:00.000Z" },
      { sessionId: "mock-older", lane: "pinned", since: "2026-05-06T08:00:00.000Z" },
    ],
    sessionNotes: [
      { sessionId, note: "Final brief ready for review", updatedAt: "2026-05-07T08:00:00.000Z" },
      { sessionId: "mock-older", note: "Interview excerpts and source notes", updatedAt: "2026-05-06T08:00:00.000Z" },
    ],
    sessionMarkers: [
      { sessionId, color: "blue", updatedAt: "2026-05-07T08:00:00.000Z" },
      { sessionId: "mock-older", color: "green", updatedAt: "2026-05-06T08:00:00.000Z" },
    ],
    selectedMarkerColor: "blue",
  });
  await sendPrompt(page, "Create the launch brief story from the interview and research notes.");
  await expect(page.locator(".message.assistant", { hasText: "Launch brief ready" })).toBeVisible();
  await expect(page.locator(".toolCard.toolCard--success", { hasText: "read" })).toBeVisible();
  await expect(page.locator(".toolCard.toolCard--success", { hasText: "write" })).toBeVisible();
  const artifact = page.locator(".artifactPreview--html", { hasText: "Open the visual launch brief" });
  await expect(artifact).toBeVisible();
  await expect(artifact.locator("iframe").contentFrame().locator("h1")).toHaveText("Make every handoff feel effortless.");
  await page.locator("#modelSettingsButton").click();
  await page.locator(".modelPickerChoice").filter({ hasText: "anthropic/claude-sonnet-4" }).click();
  await page.mouse.click(5, 5);
  await expect(page.locator("#modelSettingsPopover")).toBeHidden();
  await expect(page.locator("#modelSettingsButton")).toContainText("Claude Sonnet 4");
  if (projectName === "mobile") await artifact.getByRole("button", { name: "Minimize preview" }).click();
  await page.locator(".message.assistant", { hasText: "Launch brief ready" }).evaluate((element) => element.scrollIntoView({ block: "start" }));
  await page.addStyleTag({ content: "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}.messageTimestamp{visibility:hidden!important}" });
  await page.evaluate(async () => { await document.fonts.ready; await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))); });
}

async function prepareNeutralWorkspace(page: import("@playwright/test").Page, projectName: string, options: { addons?: boolean } = {}) {
  await page.setViewportSize(projectName === "desktop" ? { width: 1440, height: 1000 } : { width: 390, height: 844 });
  await page.request.post("/api/mock/reset", { data: { recommendedAddonsExtension: Boolean(options.addons) } });
  const model = { provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4", reasoning: true, contextWindow: 200000, maxTokens: 8192 };
  let activeSessionId = "mock-current";
  await page.route("**/api/models**", (route) => route.fulfill({ json: {
    ok: true, cwd: "/workspace/studio", current: model, thinkingLevel: "medium", thinkingLevels: ["off", "low", "medium", "high"], models: [model],
  } }));
  await page.route(/\/api\/model(?:\?.*)?$/,  (route) => route.fulfill({ json: {
    ok: true, sessionId: activeSessionId, cwd: "/workspace/studio", model, thinkingLevel: "medium", thinkingLevels: ["off", "low", "medium", "high"],
  } }));
  await page.goto("/");
  await expect(page.locator("#prompt")).toBeVisible();
  activeSessionId = await startEmptySession(page);
  await page.locator("#statusTitle").click();
  await page.locator("#statusTitle input").fill("Launch research workspace");
  await page.locator("#statusTitle input").press("Enter");
  await page.locator("#modelSettingsButton").click();
  await page.locator(".modelPickerChoice").filter({ hasText: "anthropic/claude-sonnet-4" }).click();
  await page.mouse.click(5, 5);
  await expect(page.locator("#modelSettingsButton")).toContainText("Claude Sonnet 4");
  await page.addStyleTag({ content: "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}.messageTimestamp{visibility:hidden!important}" });
}

async function prepareRecommendedAddons(page: import("@playwright/test").Page, projectName: string) {
  await page.setViewportSize(projectName === "desktop" ? { width: 1440, height: 1000 } : { width: 390, height: 844 });
  await page.request.post("/api/mock/reset", { data: { recommendedAddonsExtension: true } });
  const model = { provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4", reasoning: true, contextWindow: 200000, maxTokens: 8192 };
  let activeSessionId = "mock-current";
  await page.route("**/api/models**", (route) => route.fulfill({ json: {
    ok: true, cwd: "/workspace/studio", current: model, thinkingLevel: "medium", thinkingLevels: ["off", "low", "medium", "high"], models: [model],
  } }));
  await page.route(/\/api\/model(?:\?.*)?$/,  (route) => route.fulfill({ json: {
    ok: true, sessionId: activeSessionId, cwd: "/workspace/studio", model, thinkingLevel: "medium", thinkingLevels: ["off", "low", "medium", "high"],
  } }));
  await page.goto("/");
  await expect(page.locator("#prompt")).toBeVisible();
  activeSessionId = await startEmptySession(page);
  await page.locator("#statusTitle").click();
  await page.locator("#statusTitle input").fill("Studio launch planning");
  const renamed = page.waitForResponse((response) => response.url().endsWith("/api/session/name") && response.request().method() === "POST");
  await page.locator("#statusTitle input").press("Enter");
  const renameResponse = await renamed;
  expect(renameResponse.ok()).toBe(true);
  expect(await renameResponse.json()).toMatchObject({ sessionId: activeSessionId, sessionTitle: "Studio launch planning" });
  await expect(page.locator("#statusTitle")).toHaveText("Studio launch planning");
  await page.locator("#modelSettingsButton").click();
  await page.locator(".modelPickerChoice").filter({ hasText: "anthropic/claude-sonnet-4" }).click();
  await page.mouse.click(5, 5);
  await expect(page.locator("#modelSettingsButton")).toContainText("Claude Sonnet 4");
  await expect(page.locator('#composerSuggestions')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('.webFooterEntry[data-footer-key="local-git-footer"]')).toContainText("main");
  await page.addStyleTag({ content: "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}.messageTimestamp{visibility:hidden!important}" });
  return activeSessionId;
}

async function mockConversationTreeApi(page: import("@playwright/test").Page) {
  const timestamp = "2026-05-07T10:00:00Z";
  const treeNode = (
    id: string,
    parentId: string | null,
    preview: string,
    childCount: number,
    options: { role?: string; active?: boolean; current?: boolean } = {},
  ) => ({
    id,
    parentId,
    type: "message",
    role: options.role || "assistant",
    preview,
    timestamp,
    childCount,
    isOnActivePath: Boolean(options.active),
    isCurrentLeaf: Boolean(options.current),
  });
  const nodes = [
    treeNode("tree-root", null, "Plan the conversation tree layout", 4, { role: "user", active: true }),
    treeNode("outer-1", "tree-root", "Explore compact branch rendering", 1, { role: "custom" }),
    treeNode("nested-fork", "outer-1", "Compare nested lane strategies", 4, { role: "user" }),
    treeNode("nested-1", "nested-fork", "Reserve every visible connector lane", 0),
    treeNode("nested-2", "nested-fork", "Pack chains by their row intervals", 0),
    treeNode("nested-3", "nested-fork", "Keep nested fans from colliding", 0),
    treeNode("nested-4", "nested-fork", "Reuse lanes only after branches end", 0),
    treeNode("outer-2", "tree-root", "Try chronological branch ordering", 0),
    treeNode("outer-3", "tree-root", "Test an abandoned early branch", 0),
    treeNode("outer-4", "tree-root", "Keep the active continuation last", 1, { active: true }),
    treeNode("tree-current", "outer-4", "Nested branch graph is ready", 0, { active: true, current: true }),
  ];

  await page.route("**/api/session/tree**", (route) => route.fulfill({ json: {
    ok: true,
    sessionId: "mock-current",
    leafId: "tree-current",
    activePathIds: ["tree-root", "outer-4", "tree-current"],
    entryCount: nodes.length,
    branchPointCount: 2,
    nodes,
  } }));
}

async function mockFilesApi(page: import("@playwright/test").Page) {
  await page.route("**/api/files/tree**", async (route) => {
    const path = new URL(route.request().url()).searchParams.get("path") || "";
    const entries = path === "src"
      ? [
          { name: "app", path: "src/app", kind: "directory" },
          { name: "main.ts", path: "src/main.ts", kind: "file", size: 152 },
          { name: "styles.css", path: "src/styles.css", kind: "file", size: 84 },
        ]
      : path === visualArtifactRoot
        ? [
            { name: "image-edits", path: `${visualArtifactRoot}/image-edits`, kind: "directory" },
            { name: "showcase", path: `${visualArtifactRoot}/showcase`, kind: "directory" },
            { name: "concept.html", path: `${visualArtifactRoot}/concept.html`, kind: "file", size: 4_320 },
            { name: "launch-preview.png", path: `${visualArtifactRoot}/launch-preview.png`, kind: "file", size: 125_400 },
            { name: "notes.md", path: `${visualArtifactRoot}/notes.md`, kind: "file", size: 1_860 },
            { name: "walkthrough.webm", path: `${visualArtifactRoot}/walkthrough.webm`, kind: "file", size: 820_100 },
          ]
        : path === `${visualArtifactRoot}/image-edits`
          ? [
              { name: "final.png", path: `${visualArtifactRoot}/image-edits/final.png`, kind: "file", size: 96_500 },
              { name: "source.png", path: `${visualArtifactRoot}/image-edits/source.png`, kind: "file", size: 104_200 },
            ]
          : [
              { name: "src", path: "src", kind: "directory" },
              { name: "tests", path: "tests", kind: "directory" },
              { name: "package.json", path: "package.json", kind: "file", size: 418 },
              { name: "README.md", path: "README.md", kind: "file", size: 226 },
            ];
    await route.fulfill({ json: { ok: true, path, entries } });
  });
  await page.route(/\/api\/(?:session-)?artifacts\//, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith(".html")) {
      await route.fulfill({ contentType: "text/html", body: `<!doctype html><style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:radial-gradient(circle at 30% 20%,#5a4324,#14100b 56%,#070706);color:#fff;font:16px system-ui}.card{width:min(82vw,620px);padding:44px;border:1px solid #9b7740;border-radius:24px;background:rgba(15,12,8,.72);box-shadow:0 24px 80px #0008}small{color:#e2b15f;text-transform:uppercase;letter-spacing:.18em}h1{font-size:clamp(30px,6vw,68px);margin:.2em 0}p{color:#c8bdad;line-height:1.6}button{padding:12px 18px;border:1px solid #b68d4d;border-radius:99px;background:#e2b15f;color:#17120b;font-weight:700}</style><div class="card"><small>Interactive artifact</small><h1>Constellation</h1><p>A tactile prototype with live controls, motion, and a warm editorial palette.</p><button>Explore prototype</button></div>` });
    } else if (path.endsWith(".webm")) {
      await route.fulfill({ contentType: "video/webm", body: Buffer.from([]) });
    } else {
      await route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><defs><radialGradient id="g"><stop stop-color="#8b6630"/><stop offset="1" stop-color="#111318"/></radialGradient></defs><rect width="640" height="360" fill="url(#g)"/><circle cx="320" cy="180" r="82" fill="#e2b15f" opacity=".92"/><circle cx="320" cy="180" r="114" fill="none" stroke="#f4d9a3" opacity=".35"/></svg>' });
    }
  });
  await page.route("**/api/files/read**", async (route) => {
    const path = new URL(route.request().url()).searchParams.get("path") || "README.md";
    const artifact = path === `${visualArtifactRoot}/notes.md`;
    const content = artifact
      ? "# Artifact field notes\n\nA rendered study of the new **gallery and interactive preview** experience.\n"
      : "# pi-web\n\nA focused, responsive web UI for the pi coding agent.\n\n## Workspace Explorer\n\n- Browse the active session directory\n- Edit files with syntax highlighting\n- Save safely with revision conflict detection\n- Preview images without leaving the workspace\n";
    await route.fulfill({ json: { ok: true, path, size: content.length, readOnly: false, language: "markdown", revision: artifact ? "artifact-notes" : "showcase-readme", content } });
  });
}

async function mockGitApi(page: import("@playwright/test").Page) {
  const commit = {
    hash: "debd35dbb8ba41a56c3e6b22dbf7ed93a310443a",
    shortHash: "debd35d",
    parents: ["3179eff"],
    author: "Ashwin Pc",
    date: "2026-05-07T09:58:54.000Z",
    refs: ["HEAD -> main", "origin/main"],
    subject: "Improve showcase artifact image",
  };
  const diff = [
    "diff --git a/src/git/diffView.ts b/src/git/diffView.ts",
    "index 1111111..2222222 100644",
    "--- a/src/git/diffView.ts",
    "+++ b/src/git/diffView.ts",
    "@@ -1,5 +1,7 @@",
    "-import { renderUnifiedPatch } from \"../components/diff.js\";",
    "+import { Columns2, createElement, Rows2 } from \"lucide\";",
    "+import { renderUnifiedPatch, setDiffLayout } from \"../components/diff.js\";",
    " import type { GitFileStatus } from \"./types.js\";",
    " ",
    " export function renderUnifiedDiff(diff: string) {",
    "-  return renderUnifiedPatch(diff, { stacked: true });",
    "+  return renderUnifiedPatch(diff, { stacked: window.matchMedia(\"(max-width: 700px)\").matches });",
    " }",
    "diff --git a/src/git/commitView.ts b/src/git/commitView.ts",
    "index 3333333..4444444 100644",
    "--- a/src/git/commitView.ts",
    "+++ b/src/git/commitView.ts",
    "@@ -20,6 +20,10 @@ export function renderCommitView(options) {",
    "   container.append(card);",
    " ",
    "+  const filesTitle = document.createElement(\"h3\");",
    "+  filesTitle.textContent = `Changed files (${files.length})`;",
    "+  container.append(filesTitle, renderUnifiedDiff(diff));",
    "+",
    "   return container;",
    " }",
  ].join("\n");

  await page.route("**/api/git/repos", (route) => route.fulfill({ json: {
    ok: true,
    cwd: "/Users/ashwin/projects/pi-web",
    depth: 1,
    repos: [{ path: ".", root: "/Users/ashwin/projects/pi-web", branch: "main", upstream: "origin/main", ahead: 0, behind: 0, dirtyCount: 2, isCurrent: true }],
  } }));
  await page.route("**/api/git/status?**", (route) => route.fulfill({ json: {
    ok: true,
    isRepo: true,
    root: "/Users/ashwin/projects/pi-web",
    branch: "main",
    upstream: "origin/main",
    defaultRemoteBranch: "origin/main",
    ahead: 0,
    behind: 0,
    files: [
      { path: "src/git/diffView.ts", indexStatus: " ", worktreeStatus: "M", label: "modified", staged: false },
      { path: "src/git/commitView.ts", indexStatus: " ", worktreeStatus: "M", label: "modified", staged: false },
    ],
  } }));
  await page.route("**/api/git/log?**", (route) => route.fulfill({ json: { ok: true, isRepo: true, commits: [
    commit,
    { ...commit, hash: "3179eff000000000000000000000000000000000", shortHash: "3179eff", parents: [], refs: [], subject: "Use downloaded showcase image fixture" },
  ] } }));
  await page.route("**/api/git/commit?**", (route) => route.fulfill({ json: {
    ok: true,
    commit,
    files: [
      { path: "src/git/diffView.ts", status: "M", additions: 4, deletions: 2 },
      { path: "src/git/commitView.ts", status: "M", additions: 4, deletions: 0 },
    ],
    diff,
  } }));
  await page.route("**/api/git/diff?**", (route) => route.fulfill({ json: { ok: true, path: "src/git/diffView.ts", staged: false, diff } }));
}

test.beforeEach(async ({ page }) => {
  // Set this before navigation: CSS screenshot options do not settle the
  // model picker's asynchronous View Transition update before later clicks.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.request.post("/api/mock/reset");
  await page.request.patch("/api/settings", {
    data: {
      appearance: { density: "comfortable", accentColor: "#e2b15f", loadingAnimation: "fireworks" },
      composer: { queueMode: "steer", expanded: false },
      defaults: { model: null, thinkingLevel: null, pinNewSessions: false },
    },
  });
  const artifactDir = join(process.cwd(), ".pi", "web", "artifacts");
  await mkdir(artifactDir, { recursive: true });
  await writeFile(join(artifactDir, "e2e-test.jpg"), await readFile(join(process.cwd(), "tests", "fixtures", "showcase-artifact.jpg")));
  await ensurePreviewArtifact();
  await page.addStyleTag({
    content: `
      *, *::before, *::after {
        animation-duration: 0s !important;
        animation-delay: 0s !important;
        transition-duration: 0s !important;
        transition-delay: 0s !important;
        caret-color: transparent !important;
      }
    `,
  });
});

test.describe("visual regression", () => {
  test("focused tool activity", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Website captures use desktop and mobile");
    await prepareNeutralWorkspace(page, testInfo.project.name);
    await sendPrompt(page, "Inspect the research brief with the read tool.");
    await expect(page.locator(".toolCard.toolCard--success")).toBeVisible();
    await expect(page.locator("#stopButton")).toBeHidden();
    await sendPrompt(page, "Show progress while checking the final evidence file.");
    await expect(page.locator(".toolCard", { hasText: "Waiting for more output" })).toBeVisible();
    await expect(page).toHaveScreenshot(`capability-tool-activity-${testInfo.project.name}.png`, { fullPage: true, animations: "disabled", scale: testInfo.project.name === "mobile" ? "device" : "css" });
  });

  test("focused transcript and recovery", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Website captures use desktop and mobile");
    await prepareNeutralWorkspace(page, testInfo.project.name);
    await sendPrompt(page, "Return the launch checklist as markdown with a short code example.");
    await expect(page.locator(".message.assistant .markdownBody pre").last()).toBeVisible();
    await expect(page.locator("#stopButton")).toBeHidden();
    await sendPrompt(page, "Explain your reasoning with a thinking card before the recommendation.");
    await expect(page.locator(".toolCard--thinking")).toBeVisible();
    await expect(page.locator("#stopButton")).toBeHidden();
    await sendPrompt(page, "Retry the customer synthesis after the throttle failure.");
    await expect(page.locator(".runtimeErrorCard", { hasText: "response failed" })).toBeVisible({ timeout: 8_000 });
    await expect(page.locator("#stopButton")).toBeHidden();
    await page.evaluate(async () => { await document.fonts.ready; });
    // Hover first: Playwright may scroll the code into view. The final viewport
    // must instead show the completed recovery card at the transcript bottom.
    await page.locator(".message.assistant .markdownBody pre").first().hover();
    await scrollMessagesToBottom(page);
    await expect(page.locator(".runtimeErrorCard").getByRole("button", { name: "Retry", exact: true })).toBeInViewport();
    await expect(page.locator(".jumpToLatestButton")).toBeHidden();
    await expect(page).toHaveScreenshot(`capability-transcript-recovery-${testInfo.project.name}.png`, { fullPage: true, animations: "disabled", scale: testInfo.project.name === "mobile" ? "device" : "css" });
  });

  test("focused steer and follow-up queues", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Website captures use desktop and mobile");
    await prepareNeutralWorkspace(page, testInfo.project.name);
    await page.locator("#prompt").fill("Review the research notes slowly while I prepare a redirect.");
    await page.locator("#primaryButton").click();
    await expect(page.locator("#stopButton")).toBeVisible();
    await page.locator("#prompt").fill("Steer toward the customer evidence first.");
    await page.locator("#primaryButton").click();
    await page.locator("#queueToggle").evaluate((button: HTMLButtonElement) => button.click());
    await page.locator("#prompt").fill("Then summarize the unresolved questions.");
    await page.locator("#primaryButton").click();
    await expect(page.locator(".pendingMessage")).toHaveCount(2);
    await expect(page).toHaveScreenshot(`capability-queues-${testInfo.project.name}.png`, { fullPage: true, animations: "disabled", scale: testInfo.project.name === "mobile" ? "device" : "css" });
  });

  test("focused restored attachment draft", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Website captures use desktop and mobile");
    await prepareNeutralWorkspace(page, testInfo.project.name);
    await page.locator("#imageInput").setInputFiles([
      { name: "research-board.png", mimeType: "image/png", buffer: Buffer.from("89504e470d0a1a0a", "hex") },
      { name: "interview-notes.txt", mimeType: "text/plain", buffer: Buffer.from("Product-neutral interview notes") },
    ]);
    await expect(page.locator(".attachmentChip")).toHaveCount(2);
    await page.reload();
    await expect(page.locator(".attachmentChip")).toHaveCount(2);
    await expect(page.locator("#prompt")).toHaveValue("");
    await expect(page.locator("#primaryButton")).toBeEnabled();
    await expectStillwater(page);
    await expect(page).toHaveScreenshot(`capability-attachments-${testInfo.project.name}.png`, { fullPage: true, animations: "disabled", scale: testInfo.project.name === "mobile" ? "device" : "css" });
  });

  test("focused models context and compaction", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Website captures use desktop and mobile");
    await prepareNeutralWorkspace(page, testInfo.project.name);
    await sendPrompt(page, "Summarize the launch decisions and supporting evidence.");
    await expect(page.locator("#stopButton")).toBeHidden();
    await page.locator("#prompt").fill("/compact Preserve launch decisions and evidence");
    await page.locator("#primaryButton").click();
    await expect(page.locator(".message.system.compaction")).toContainText("Context compacted");
    await scrollMessagesToBottom(page);
    // The seeded model is already selected. Choosing it closes the picker;
    // this scene intentionally captures the open settings instead.
    await page.locator("#modelSettingsButton").click();
    await expect(page.locator("#modelSettingsButton")).toContainText("Claude Sonnet 4");
    await expect(page.locator("#modelSettingsPopover")).toBeVisible();
    await expect(page.locator(".modelPickerChoice")).toContainText("anthropic/claude-sonnet-4");
    await expect(page).toHaveScreenshot(`capability-models-context-${testInfo.project.name}.png`, { fullPage: true, animations: "disabled", scale: testInfo.project.name === "mobile" ? "device" : "css" });
  });

  test("focused quote and branch actions", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Website captures use desktop and mobile");
    await prepareNeutralWorkspace(page, testInfo.project.name);
    await sendPrompt(page, "Draft the decision note in markdown.");
    const paragraph = page.locator(".message.assistant .body p", { hasText: "Here is" }).last();
    await paragraph.evaluate((element: HTMLElement) => {
      const text = element.firstChild as Text; const start = text.data.indexOf("Here is");
      const range = document.createRange(); range.setStart(text, start); range.setEnd(text, start + 7);
      const selection = getSelection()!; selection.removeAllRanges(); selection.addRange(range);
      element.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    });
    await page.getByRole("button", { name: "Reply", exact: true }).click();
    await page.getByRole("textbox", { name: "Question for quote 1" }).fill("Which branch preserves the mobile draft?");
    await page.getByRole("button", { name: "Confirm question" }).click();
    await page.locator("#prompt").fill("Compare this with the alternate approach.");
    await expect(page.locator(".quoteReplySummaryButton")).toContainText("1 linked reply");
    await expect(page).toHaveScreenshot(`capability-branch-actions-${testInfo.project.name}.png`, { fullPage: true, animations: "disabled", scale: testInfo.project.name === "mobile" ? "device" : "css" });
  });

  test("focused Mermaid viewer", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Website captures use desktop and mobile");
    await prepareNeutralWorkspace(page, testInfo.project.name);
    await sendPrompt(page, "Map the launch handoff as a Mermaid diagram.");
    await expect(page.locator(".mermaidDiagram > svg")).toBeVisible();
    await page.getByRole("button", { name: "Open diagram viewer" }).click();
    await expect(page.getByRole("dialog", { name: "Diagram viewer" })).toBeVisible();
    await expect(page).toHaveScreenshot(`capability-mermaid-viewer-${testInfo.project.name}.png`, { fullPage: true, animations: "disabled", scale: testInfo.project.name === "mobile" ? "device" : "css" });
  });

  test("focused completion notifications", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Website captures use desktop and mobile");
    await prepareNeutralWorkspace(page, testInfo.project.name);
    await openSessionDrawerFooterAction(page, "Preferences");
    await page.locator("#settingsNavNotifications").click();
    await expect(page.locator("#settingRunNotificationsCheckbox")).toBeVisible();
    await expect(page).toHaveScreenshot(`capability-notifications-${testInfo.project.name}.png`, { fullPage: true, animations: "disabled", scale: testInfo.project.name === "mobile" ? "device" : "css" });
  });

  test("focused trusted device handoff", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Website captures use desktop and mobile");
    const securityState = { mode: "passkey", policy: "authenticated", methods: ["passkey"], identity: { id: "owner", displayName: "Owner" }, passkeys: [{ id: "primary", name: "Primary", createdAt: Date.now() }], sessions: [], apiTokens: [], deviceGrants: [] };
    await page.route("**/api/auth/security", route => route.fulfill({ json: securityState }));
    await page.route("**/api/auth/device-grants", route => route.fulfill({
      status: 201,
      json: { id: "visual-grant", secret: "single-use-visual-grant", expiresAt: Date.now() + 120_000, url: "https://demo.pi-web.dev/api/auth/device?grant=single-use-visual-grant" },
    }));
    await prepareNeutralWorkspace(page, testInfo.project.name);
    await openSessionDrawerFooterAction(page, "System");
    await page.locator("#settingsNavAccess").click();
    await page.getByRole("button", { name: "＋ Connect a device", exact: true }).click();
    await page.getByRole("button", { name: "Create add-device link" }).click();
    await expect(page.getByLabel("Add-device link")).toHaveValue(/single-use-visual-grant/);
    await expect(page.getByRole("img", { name: "Add device QR code" })).toBeVisible();
    await page.getByRole("img", { name: "Add device QR code" }).scrollIntoViewIfNeeded();
    await expect(page).toHaveScreenshot(`capability-device-handoff-${testInfo.project.name}.png`, { fullPage: true, animations: "disabled", scale: testInfo.project.name === "mobile" ? "device" : "css" });
  });

  test("focused recommended add-ons", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Website captures use desktop and mobile");
    const project = testInfo.project.name;
    for (const scene of ["artifact-reference", "notepad", "github", "suggested-reply", "git-footer"] as const) {
      const sessionId = await prepareRecommendedAddons(page, project);
      if (scene === "notepad") await openLauncherAction(page, "Notepad");
      if (scene === "github") {
        await mockGitApi(page); await openLauncherAction(page, "Session details"); await page.locator("#sessionInfoGit").click(); await page.locator(".gitExtensionTab", { hasText: "GitHub" }).click();
      }
      if (scene === "suggested-reply") {
        await sendPrompt(page, "Help me prepare the launch brief.");
        await expect(page.locator("#stopButton")).toBeHidden();
        // Suggested reply is offered when a session is opened. The mock runner
        // does not execute extension agent_end handlers, so reopen it here.
        await page.reload();
        await page.addStyleTag({ content: "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}.messageTimestamp{visibility:hidden!important}" });
        await page.locator("#modelSettingsButton").click();
        await page.locator(".modelPickerChoice").filter({ hasText: "anthropic/claude-sonnet-4" }).click();
        await expect(page.locator("#modelSettingsPopover")).toBeHidden();
        await expect(page.locator("#modelSettingsButton")).toContainText("Claude Sonnet 4");
        await expect(page.locator('#composerSuggestions').getByRole('button', { name: 'Review accessibility', exact: true })).toBeVisible();
      }
      if (scene === "artifact-reference") {
        const accepted = page.waitForResponse((response) => response.url().endsWith("/api/prompt") && response.request().method() === "POST");
        await sendPrompt(page, "Create an HTML artifact for the launch brief.");
        await accepted;
        if (project === "mobile") await expect(page.locator("#promptForm")).toHaveClass(/compactInactive/);
        // Touch sends now dismiss editing; explicitly restore this scene's
        // editing viewport. Desktop sends retain focus without intervention.
        await page.locator("#prompt").focus();
        await expect(page.locator(".artifactPreview--html")).toBeVisible();
        await expect(page.locator("#stopButton")).toBeHidden();
        const reference = page.getByRole("button", { name: "Reference" });
        await expect(reference).toHaveAttribute("title", "Copy an artifact reference");
        await expect(reference.locator("xpath=ancestor::div[contains(concat(' ',normalize-space(@class),' '),' artifactPreview ')][1]")).toHaveAttribute("data-artifact-name", "preview.html");
        await reference.click();
        const result = page.locator(".artifactPreviewActionResult");
        await expect.poll(async () => await result.count() || await page.getByRole("button", { name: "Failed" }).count()).toBeGreaterThan(0);
        const failed = page.getByRole("button", { name: "Failed" });
        if (await failed.count()) throw new Error(`Artifact reference failed: ${await failed.getAttribute("title")}`);
        await expect(result).toContainText("Markdown link");
        const scopedPrefix = `/api/session-artifacts/${encodeURIComponent(sessionId)}/`;
        await expect(result).toContainText(`${scopedPrefix}preview.html`);
        // Assert real provenance first, then normalize the randomized session ID
        // so this visual fixture measures the reference layout, not UUID length.
        await result.evaluate((element, prefix) => {
          const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
          let text: Node | null;
          while ((text = walker.nextNode())) text.textContent = text.textContent?.replaceAll(prefix, "/api/session-artifacts/s/") || "";
        }, scopedPrefix);
      }
      if (scene === "artifact-reference") {
        await page.locator("#modelSettingsButton").click();
        await page.locator(".modelPickerChoice").filter({ hasText: "anthropic/claude-sonnet-4" }).click();
        await expect(page.locator("#modelSettingsPopover")).toBeHidden();
        await expect(page.locator("#modelSettingsButton")).toContainText("Claude Sonnet 4");
        await expect(page.locator("#promptForm")).toHaveClass(/compactInactive/);
        // Frame the reference card explicitly on both viewports. Footer/model
        // transitions otherwise leave mobile at a timing-dependent scroll offset.
        await page.locator(".artifactPreview--html").evaluate((element) => {
          element.scrollIntoView({ block: "start" });
          const messages = document.querySelector("#messages");
          const message = element.closest(".message");
          if (messages && message) messages.scrollTop -= parseFloat(getComputedStyle(message).getPropertyValue("--message-inline-padding")) || 0;
        });
        await page.mouse.move(0, 0);
      }
      if (scene === "git-footer") {
        const footer = page.locator('.webFooterEntry[data-footer-key="local-git-footer"]');
        await expect(footer).toContainText("↑2");
        await expect(footer.locator('[aria-label="dirty (~1 ?1)"]')).toContainText("● (~1 ?1)");
      }
      await expect(page).toHaveScreenshot(`addon-${scene}-${project}.png`, { fullPage: true, animations: "disabled", scale: project === "mobile" ? "device" : "css" });
      if (scene === "suggested-reply") {
        // Publish current native captures even when a small styling change is
        // within comparison tolerance, so website assets can be refreshed.
        const capture = testInfo.outputPath(`addon-${scene}-${project}-current.png`);
        await page.screenshot({ path: capture, fullPage: true, animations: "disabled", scale: project === "mobile" ? "device" : "css" });
        await testInfo.attach("Current suggested reply", { path: capture, contentType: "image/png" });
      }
      await page.unrouteAll({ behavior: "ignoreErrors" });
    }
  });

  test("focused experimental orchestration", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Website captures use desktop and mobile");
    await page.setViewportSize(testInfo.project.name === "desktop" ? { width: 1440, height: 1000 } : { width: 390, height: 844 });
    await page.request.post("/api/mock/reset");
    await seedSessionUiState(page, { sessionOrigins: [{ sessionId: "mock-older", originSessionId: "mock-current", kind: "spawn", updatedAt: "2026-01-01T00:00:00.000Z" }] });
    await page.route(/\/api\/sessions(?:\?.*)?$/, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      const labels = new Map([["mock-current", "Launch research coordinator"], ["mock-older", "Evidence review worker"]]);
      const sessions = Array.isArray(body.sessions) ? body.sessions.map((session: { id?: string; sessionId?: string; name?: string; title?: string }) => {
        const label = labels.get(session.sessionId || session.id || "");
        return label ? { ...session, name: label, title: label } : session;
      }) : body.sessions;
      await route.fulfill({ response, json: { ...body, sessions } });
    });
    await page.goto("/");
    await page.locator("#sessionButton").click();
    const drawer = page.locator("#sessionDrawer");
    await drawer.locator('.sessionItem[data-session-id="mock-current"] .sessionWorkerBranchToggle').click();
    await expect(drawer).toContainText("Evidence review worker");
    await expect(page).toHaveScreenshot(`addon-session-orchestration-${testInfo.project.name}.png`, { fullPage: true, animations: "disabled", scale: testInfo.project.name === "mobile" ? "device" : "css" });
  });

  test("website work story", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Website captures use the maintained desktop and mobile projects");
    await prepareWebsiteWorkStory(page, testInfo.project.name);

    await expect(page).toHaveScreenshot(`website-work-${testInfo.project.name}.png`, {
      fullPage: true,
      animations: "disabled",
      scale: testInfo.project.name === "mobile" ? "device" : "css",
    });
  });

  test("website extension workflow", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Website captures use the maintained desktop and mobile projects");
    await prepareWebsiteWorkStory(page, testInfo.project.name);

    await openLauncherAction(page, "Decisions");
    const panel = page.locator("#webExtensionPanel");
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("heading", { name: "Launch decisions" })).toBeVisible();
    await expect(panel.locator(".launchDecision")).toHaveCount(3);
    await expect(panel.getByRole("status")).toHaveText("3 decisions ready for launch");
    await page.evaluate(async () => { await document.fonts.ready; await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))); });

    await expect(page).toHaveScreenshot(`website-extension-${testInfo.project.name}.png`, {
      fullPage: true,
      animations: "disabled",
      scale: testInfo.project.name === "mobile" ? "device" : "css",
    });
  });

  test("core everyday workspace", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Website captures use the maintained desktop and mobile projects");
    await prepareWebsiteWorkStory(page, testInfo.project.name);
    await page.locator("#prompt").fill("Add one final accessibility review before handoff.");
    await page.locator(".actionLauncherToggle").click();
    await expect(page.locator(".actionLauncher")).toHaveClass(/open/);

    await expect(page).toHaveScreenshot(`core-everyday-${testInfo.project.name}.png`, {
      fullPage: true,
      animations: "disabled",
      scale: testInfo.project.name === "mobile" ? "device" : "css",
    });
  });

  test("recommended add-ons workspace", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Website captures use the maintained desktop and mobile projects");
    await prepareRecommendedAddons(page, testInfo.project.name);
    await openLauncherAction(page, "Notepad");
    const panel = page.locator("#webExtensionPanel");
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("heading", { name: "Global notepad" })).toBeVisible();
    await expect(panel).toContainText("Review the launch checklist with the team");
    await expect(panel).toContainText("Use the compact composer for phone layouts");

    await expect(page).toHaveScreenshot(`recommended-addons-${testInfo.project.name}.png`, {
      fullPage: true,
      animations: "disabled",
      scale: testInfo.project.name === "mobile" ? "device" : "css",
    });
  });

  test("recommended GitHub add-on", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Website captures use the maintained desktop and mobile projects");
    await mockGitApi(page);
    await prepareRecommendedAddons(page, testInfo.project.name);
    await openLauncherAction(page, "Session details");
    await page.locator("#sessionInfoGit").click();
    const githubTab = page.locator(".gitExtensionTab", { hasText: "GitHub" });
    await expect(githubTab).toBeVisible();
    await githubTab.click();
    await expect(page.locator(".ghPanel")).toContainText("Clarify keyboard shortcuts in onboarding");

    await expect(page).toHaveScreenshot(`recommended-github-${testInfo.project.name}.png`, {
      fullPage: true,
      animations: "disabled",
      scale: testInfo.project.name === "mobile" ? "device" : "css",
    });
  });

  test("hero showcase", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Covered by mobile and desktop visual snapshots");

    if (testInfo.project.name === "desktop") await page.setViewportSize({ width: 1280, height: 1000 });

    await page.goto("/");
    await expect(page.locator("#prompt")).toBeVisible();
    await startEmptySession(page);
    const state = await (await page.request.get("/api/state")).json();
    await seedSessionShowcaseState(page, state.sessionId, state.sessionTitle || "New session");
    // The bar renders the focused lane only. Two showcase sessions are pinned;
    // parked and bookmarked sessions remain available from the lanes drawer.
    await expect(page.locator(".sessionBarTab.pinned")).toHaveCount(2);

    await sendPrompt(page, "showcase");
    await expect(page.locator(".message.assistant .markdownBody pre").last()).toBeVisible();
    await expect(page.locator(".toolCard.toolCard--success", { hasText: "read" })).toBeVisible();
    await expect(page.locator(".toolCard.toolCard--success", { hasText: "edit" })).toBeVisible();
    await expect(page.locator(".message.assistant .imageFrame")).toBeVisible();
    await expect(page.locator("#stopButton")).toBeHidden();
    if (testInfo.project.name === "mobile") await scrollMessagesToBottom(page);

    // Desktop showcases the full editing control; mobile showcases the compact
    // control. Establish that state explicitly rather than relying on send focus.
    if (testInfo.project.name === "desktop") {
      await page.locator("#prompt").focus();
      await expect(page.locator("#promptForm")).not.toHaveClass(/compactInactive/);
    } else {
      await page.locator("#prompt").blur();
      await expect(page.locator("#promptForm")).toHaveClass(/compactInactive/);
    }
    await expect(page.locator("#modelSettingsButton")).toHaveScreenshot(`model-picker-${testInfo.project.name}.png`, {
      animations: "disabled",
      maxDiffPixelRatio: 0.001,
    });
    // The README showcase presents the compact composer with its app launcher open.
    await page.locator("#prompt").blur();
    await page.locator(".actionLauncherToggle").click();
    await expect(page.locator(".actionLauncher")).toHaveClass(/open/);
    if (testInfo.project.name === "desktop") {
      // The maintained desktop scene starts at the transcript top. Do not let
      // streaming/reconciliation timing choose between its top and its end.
      await page.locator("#messages").evaluate(element => { element.scrollTop = 0; });
    }
    await expect(page).toHaveScreenshot(`hero-showcase-${testInfo.project.name}.png`, {
      fullPage: true,
      animations: "disabled",
    });
  });

  test("new session", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Covered by mobile and desktop visual snapshots");

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await startEmptySession(page);
    const emptyState = page.locator("#emptyCwdChooser");
    await expect(emptyState).toBeVisible();
    await expect(emptyState.locator("#identityNewSessionStill")).toBeVisible();
    await expect(emptyState.getByRole("button", { name: "Change working directory" })).toBeVisible();

    await expect(page).toHaveScreenshot(`new-session-${testInfo.project.name}.png`, {
      fullPage: true,
      animations: "disabled",
      scale: testInfo.project.name === "mobile" ? "device" : "css",
    });
  });

  test("session drawer worker branches", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Covered by mobile and desktop visual snapshots");
    if (testInfo.project.name === "desktop") await page.setViewportSize({ width: 1280, height: 900 });

    await seedSessionUiState(page, {
      sessionOrigins: [{ sessionId: "mock-older", originSessionId: "mock-current", kind: "spawn", updatedAt: "2026-01-01T00:00:00.000Z" }],
      sessionMarkers: [{ sessionId: "mock-current", color: "yellow", updatedAt: "2026-01-01T00:00:00.000Z" }],
    });
    await page.goto("/");
    await page.locator("#sessionButton").click();
    const drawer = page.locator("#sessionDrawer");
    await expect(drawer).toBeVisible();
    await expect(drawer.locator(".sessionColorFilterButton")).toHaveCount(1);
    await expect(drawer.locator(".sessionBucketFilter")).toHaveCount(8);
    await page.addStyleTag({ content: "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}" });

    await expect(drawer).toHaveScreenshot(`session-workers-collapsed-${testInfo.project.name}.png`, {
      animations: "disabled",
      scale: testInfo.project.name === "mobile" ? "device" : "css",
    });
    await drawer.locator('.sessionItem[data-session-id="mock-current"] .sessionWorkerBranchToggle').click();
    await expect(drawer.locator('.sessionItem[data-session-id="mock-older"]')).toBeVisible();
    await expect(drawer).toHaveScreenshot(`session-workers-expanded-${testInfo.project.name}.png`, {
      animations: "disabled",
      scale: testInfo.project.name === "mobile" ? "device" : "css",
    });
  });

  test("session lanes", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Covered by mobile and desktop visual snapshots");
    if (testInfo.project.name === "desktop") await page.setViewportSize({ width: 1600, height: 1000 });

    await seedSessionShowcaseState(page);
    await page.goto("/");
    await openAllLaneOverview(page);
    await expect(page.locator(".sessionLaneDrawer")).toBeVisible();
    await expect(page.locator('.sessionLaneDrawerSection[data-lane="pinned"] .sessionLaneDrawerCard')).toHaveCount(2);
    await expect(page.locator('.sessionLaneDrawerSection[data-lane="parked"]')).toBeHidden();
    await page.getByRole("tab", { name: "Parked", exact: true }).click();
    await expect(page.locator('.sessionLaneDrawerSection[data-lane="parked"]')).toBeVisible();
    await expect(page.locator('.sessionLaneDrawerSection[data-lane="parked"]')).toContainText("Resume after the next release");
    await page.getByRole("tab", { name: "Bookmarks", exact: true }).click();
    await expect(page.locator('.sessionLaneDrawerSection[data-lane="bookmarks"]')).toBeVisible();
    await expect(page.locator('.sessionLaneDrawerSection[data-lane="bookmarks"]')).toContainText("Reference implementation");
    await page.getByRole("tab", { name: "Pinned", exact: true }).click();
    await expect(page.locator('.sessionLaneDrawerSection[data-lane="bookmarks"]')).toBeHidden();

    await expect(page).toHaveScreenshot(`session-lanes-${testInfo.project.name}.png`, {
      fullPage: true,
      animations: "disabled",
      scale: testInfo.project.name === "mobile" ? "device" : "css",
    });
  });

  test("system information", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Covered by mobile and desktop visual snapshots");
    if (testInfo.project.name === "desktop") await page.setViewportSize({ width: 1280, height: 1000 });

    await page.goto("/");
    await openSessionDrawerFooterAction(page, "System");
    if (!await page.locator("#systemInfoPanel").isVisible()) await page.locator("#settingsNavOverview").click();
    await expect(page.locator("#systemInfoPanel")).toBeVisible();
    await expect(page.locator("#systemInfoPanel").getByRole("heading", { name: "Host machine" })).toBeVisible();

    await expect(page).toHaveScreenshot(`system-info-${testInfo.project.name}.png`, {
      fullPage: true,
      animations: "disabled",
    });
  });

  test("conversation tree", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Covered by mobile and desktop visual snapshots");
    if (testInfo.project.name === "desktop") await page.setViewportSize({ width: 1280, height: 1000 });

    await mockConversationTreeApi(page);
    await page.goto("/");
    await openLauncherAction(page, "Conversation tree");
    const panel = page.locator(".conversationTreePanel");
    await expect(panel).toBeVisible();
    await expect(panel.locator(".conversationTreeNode")).toHaveCount(11);
    await expect(panel.locator(".conversationTreeGraphPath")).toHaveCount(10);
    await expect(panel.locator(".conversationTreeBadge.branch")).toHaveText(["4 branches", "4 branches"]);
    await expect(panel.locator(".conversationTreeNode").last()).toHaveAttribute("data-node-id", "tree-current");

    if (testInfo.project.name === "desktop") {
      await expect(page).toHaveScreenshot("conversation-tree-desktop.png", {
        fullPage: true,
        animations: "disabled",
        scale: testInfo.project.name === "mobile" ? "device" : "css",
      });
    } else {
      await expect(panel).toHaveScreenshot("conversation-tree-mobile.png", {
        animations: "disabled",
        scale: testInfo.project.name === "mobile" ? "device" : "css",
      });
    }
  });

  test("workspace explorer", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Covered by mobile and desktop visual snapshots");
    if (testInfo.project.name === "desktop") await page.setViewportSize({ width: 1600, height: 1000 });
    await mockFilesApi(page);

    await page.goto("/");
    await openLauncherAction(page, "File explorer");
    await page.locator(".fileTreeDirectory summary", { hasText: "src" }).click();
    await expect(page.locator('.fileTreeFile[title="src/main.ts"]')).toBeVisible();
    await page.locator('.fileTreeFile[title="README.md"]').click();
    await expect(page.locator(".fileTab.active")).toContainText("README.md");
    await expect(page.locator(".cm-editor")).toBeVisible();

    await expect(page).toHaveScreenshot(`workspace-explorer-${testInfo.project.name}.png`, {
      fullPage: true,
      animations: "disabled",
      scale: testInfo.project.name === "mobile" ? "device" : "css",
    });
  });

  test("artifacts explorer", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Covered by mobile and desktop visual snapshots");
    if (testInfo.project.name === "desktop") await page.setViewportSize({ width: 1600, height: 1000 });
    await mockFilesApi(page);

    await page.goto("/");
    await openLauncherAction(page, "File explorer");
    await page.locator("#filesArtifactsScope").click();
    await expect(page.locator(`.artifactGalleryCard[data-artifact-path="${visualArtifactRoot}/launch-preview.png"] img`)).toBeVisible();
    const thumbnail = page.locator(`.artifactGalleryCard[data-artifact-path="${visualArtifactRoot}/concept.html"] iframe`);
    await expect(thumbnail.contentFrame().locator("h1")).toHaveText("Constellation");

    await expect(page).toHaveScreenshot(`artifacts-explorer-${testInfo.project.name}.png`, {
      fullPage: true,
      animations: "disabled",
      scale: testInfo.project.name === "mobile" ? "device" : "css",
    });
  });

  test("large interactive artifact preview", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Covered by mobile and desktop visual snapshots");
    if (testInfo.project.name === "desktop") await page.setViewportSize({ width: 1600, height: 1000 });
    await mockFilesApi(page);

    await page.goto("/");
    await openLauncherAction(page, "File explorer");
    await page.locator("#filesArtifactsScope").click();
    await page.getByRole("button", { name: "Preview concept.html" }).click();
    const preview = page.locator("#artifactBrowserPreviewBody iframe");
    await expect(preview.contentFrame().locator("h1")).toHaveText("Constellation");

    await expect(page).toHaveScreenshot(`artifact-preview-${testInfo.project.name}.png`, {
      fullPage: true,
      animations: "disabled",
      scale: testInfo.project.name === "mobile" ? "device" : "css",
    });
  });

  test("diff review", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Covered by mobile and desktop visual snapshots");

    await page.goto("/");
    await startEmptySession(page);
    await sendPrompt(page, "edit diff");
    await expect(page.locator(".toolCard.toolCard--success", { hasText: "edit" })).toBeVisible();
    await scrollMessagesToBottom(page);

    await expect(page).toHaveScreenshot(`diff-review-${testInfo.project.name}.png`, {
      fullPage: true,
      animations: "disabled",
    });
  });

  test("git diff viewer", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name === "tablet", "Covered by mobile and desktop visual snapshots");
    if (testInfo.project.name === "desktop") await page.setViewportSize({ width: 1280, height: 1000 });
    await mockGitApi(page);

    await page.goto("/");
    await openLauncherAction(page, "Session details");
    await page.locator("#sessionInfoGit").click();
    await page.locator("#gitGraphTab").click();
    await page.locator(".gitCommitItem").first().click();
    await expect(page.locator(".gitCommitDetails")).toBeVisible();
    await expect(page.locator(".gitPatchFile").first()).toBeVisible();

    await expect(page).toHaveScreenshot(`git-diff-viewer-${testInfo.project.name}.png`, {
      fullPage: true,
      animations: "disabled",
      scale: testInfo.project.name === "mobile" ? "device" : "css",
    });
  });
});
