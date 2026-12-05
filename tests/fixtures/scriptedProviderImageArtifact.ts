import { createHash } from "node:crypto";
import { constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { attachmentPngBase64, attachmentReport, attachmentReportInput, attachmentReportOutput } from "./scriptedProviderAttachments.js";

export const imageArtifactPlan = Object.freeze({ input: "show artifact", final: "Here is a screenshot:\n\n![e2e-test](/api/artifacts/e2e-test.png)" });
export const reportArtifactPlan = Object.freeze({ input: attachmentReportInput, final: attachmentReportOutput });
export const longReportArtifactPlan = Object.freeze({ input: "show long markdown artifact", final: "Here is a long markdown artifact:\n\n[Long artifact report](/api/artifacts/long-report.md)" });
export const htmlArtifactPlan = Object.freeze({ input: "show html artifact", final: "Here is an HTML artifact:\n\n[Interactive preview](/api/artifacts/preview.html)" });
export const videoArtifactPlan = Object.freeze({ input: "show video artifact", final: "Here is a video artifact:\n\n[e2e-video-artifact.webm](/api/artifacts/e2e-video-artifact.webm)" });
export const audioArtifactPlan = Object.freeze({ input: "show audio artifact", final: "Here is an audio artifact:\n\n[e2e-audio-artifact.mp3](/api/artifacts/e2e-audio-artifact.mp3)" });
export const artifactPlans = Object.freeze({ videoArtifact: videoArtifactPlan, audioArtifact: audioArtifactPlan, imageArtifact: imageArtifactPlan, reportArtifact: reportArtifactPlan, longReportArtifact: longReportArtifactPlan, htmlArtifact: htmlArtifactPlan });
export type ArtifactScenario = keyof typeof artifactPlans;
export function isArtifactScenario(value: unknown): value is ArtifactScenario { return value === "videoArtifact" || value === "audioArtifact" || value === "imageArtifact" || value === "reportArtifact" || value === "longReportArtifact" || value === "htmlArtifact"; }
export function artifactPlan(scenario: ArtifactScenario) {
  if (!isArtifactScenario(scenario)) throw new Error("Unknown finite artifact profile");
  return artifactPlans[scenario];
}
// Exact original image beforeAll data. HTML is written as inert data, never executed here.
const previewHtml = `<!doctype html><html><body>
<h1>HTML artifact</h1>
<p id="static">Rendered in a sandboxed iframe.</p>
<p id="script-status">script did not run</p>
<script>
  const statuses = [];
  document.getElementById("script-status").textContent = "script ran";
  try {
    parent.document.body.dataset.artifactAccess = "unexpected";
    statuses.push("parent accessible");
  } catch (error) {
    statuses.push("parent blocked");
  }
  try {
    localStorage.getItem("sandbox-probe");
    statuses.push("localStorage accessible");
  } catch (error) {
    statuses.push("localStorage blocked");
  }
  try {
    statuses.push(document.cookie ? "cookies visible" : "cookies empty");
  } catch (error) {
    statuses.push("cookies blocked");
  }
  const list = document.createElement("ul");
  list.id = "sandbox-status";
  for (const status of statuses) {
    const item = document.createElement("li");
    item.textContent = status;
    list.append(item);
  }
  document.body.append(list);
</script>
</body></html>`;
export function imageArtifactFiles(): ReadonlyArray<Readonly<{ name: string; bytes: Buffer }>> {
  return [
    { name: "e2e-test.png", bytes: Buffer.from(attachmentPngBase64, "base64") },
    { name: "report.md", bytes: Buffer.from(attachmentReport) },
    { name: "long-report.md", bytes: Buffer.from(`# Long artifact report\n\n${Array.from({ length: 80 }, (_, index) => `## Section ${index + 1}\n\nLong artifact content stays in the conversation scrollbar.`).join("\n\n")}\n`) },
    { name: "preview.html", bytes: Buffer.from(previewHtml) },
    { name: "e2e-video-artifact.webm", bytes: Buffer.from([]) },
    { name: "e2e-audio-artifact.mp3", bytes: Buffer.from("MP3") },
    { name: "e2e-toolpath.gcode", bytes: Buffer.from("G1 X0 Y0\nG1 X10 Y10 E1\n") },
    { name: "preview-brief.pdf", bytes: Buffer.from("%PDF-1.1\n1 0 obj<</Type/Catalog>>endobj\n%%EOF\n") },
  ];
}
type OwnedArtifactFiles = "image" | "visual" | "gallery-composer";
function ownedArtifactFiles(profile: OwnedArtifactFiles) {
  if (profile === "image" || profile === "gallery-composer") return imageArtifactFiles();
  if (profile !== "visual") throw new Error("Unknown finite owned file profile");
  const source = new URL("./showcase-artifact.jpg", import.meta.url); const before = lstatSync(source);
  if (!before.isFile() || before.isSymbolicLink() || before.size > 1024 * 1024 || before.nlink !== 1) throw new Error("Original visual JPG source refused");
  const bytes = readFileSync(source); const after = lstatSync(source);
  if (bytes.length !== before.size || after.dev !== before.dev || after.ino !== before.ino || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) throw new Error("Original visual JPG changed");
  return [{ name: "e2e-test.jpg", bytes }, imageArtifactFiles().find(file => file.name === "preview.html")!];
}
export interface ImageArtifactIdentity { readonly dev: number; readonly ino: number; readonly uid: number; readonly size: number; readonly sha256: string }
export interface ImageArtifactOwnership { readonly directories: readonly ImageArtifactIdentity[]; readonly files: readonly ImageArtifactIdentity[] }
export function assertImageArtifactIdentity(actual: ImageArtifactIdentity, expected: ImageArtifactIdentity): void {
  if (["dev", "ino", "uid", "size", "sha256"].some(key => actual[key as keyof ImageArtifactIdentity] !== expected[key as keyof ImageArtifactIdentity])) throw new Error("Original image artifact identity/bytes changed");
}
function directories(workspace: string, uid: number): ImageArtifactIdentity[] {
  const result: ImageArtifactIdentity[] = [];
  for (const path of [workspace, join(workspace, ".pi"), join(workspace, ".pi/web"), join(workspace, ".pi/web/artifacts")]) {
    const stat = lstatSync(path);
    if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(path) !== path || stat.uid !== uid || (stat.mode & 0o022) !== 0
      || (result.length && stat.dev !== result[0]!.dev)) throw new Error("Owned image artifact ancestor refused");
    // Directory size changes with file insertion; only stable physical identity is retained.
    result.push({ dev: stat.dev, ino: stat.ino, uid: stat.uid, size: 0, sha256: "directory" });
  }
  return result;
}
export function inspectImageArtifacts(workspace: string, uid: number, expected?: ImageArtifactOwnership, profile: OwnedArtifactFiles = "image"): ImageArtifactOwnership {
  const parents = directories(workspace, uid); const files: ImageArtifactIdentity[] = [];
  for (const item of ownedArtifactFiles(profile)) {
    const path = join(workspace, ".pi/web/artifacts", item.name); const before = lstatSync(path);
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const opened = fstatSync(fd);
      if (!opened.isFile() || before.isSymbolicLink() || realpathSync(path) !== path || opened.uid !== uid || opened.dev !== parents[0]!.dev || opened.nlink !== 1
        || (opened.mode & 0o777) !== 0o600 || opened.ino !== before.ino || opened.dev !== before.dev || opened.size !== item.bytes.length) throw new Error("Owned image artifact file refused");
      const bytes = Buffer.alloc(item.bytes.length); let offset = 0;
      while (offset < bytes.length) { const count = readSync(fd, bytes, offset, bytes.length - offset, offset); if (!count) throw new Error("Truncated image artifact"); offset += count; }
      const after = fstatSync(fd); const named = lstatSync(path);
      if (!bytes.equals(item.bytes) || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs
        || after.mode !== opened.mode || after.uid !== opened.uid || after.nlink !== 1
        || named.isSymbolicLink() || named.ino !== opened.ino || named.dev !== opened.dev || named.nlink !== 1 || named.mode !== opened.mode || named.uid !== uid || named.size !== opened.size) throw new Error("Image artifact changed during observation");
      files.push({ dev: opened.dev, ino: opened.ino, uid, size: opened.size, sha256: createHash("sha256").update(bytes).digest("hex") });
    } finally { closeSync(fd); }
  }
  const afterParents = directories(workspace, uid);
  parents.forEach((value, index) => assertImageArtifactIdentity(afterParents[index]!, value));
  if (expected) {
    if (expected.directories.length !== parents.length || expected.files.length !== files.length) throw new Error("Image artifact ownership cardinality changed");
    parents.forEach((value, index) => assertImageArtifactIdentity(value, expected.directories[index]!));
    files.forEach((value, index) => assertImageArtifactIdentity(value, expected.files[index]!));
  }
  return Object.freeze({ directories: Object.freeze(parents), files: Object.freeze(files) });
}
export function prepareImageArtifacts(workspace: string, uid: number, profile: OwnedArtifactFiles = "image"): ImageArtifactOwnership {
  const parent = lstatSync(workspace);
  if (!parent.isDirectory() || parent.isSymbolicLink() || realpathSync(workspace) !== workspace || parent.uid !== uid || (parent.mode & 0o777) !== 0o700) throw new Error("Owned image workspace refused");
  for (const path of [join(workspace, ".pi"), join(workspace, ".pi/web")]) {
    try { mkdirSync(path, { mode: 0o700 }); } catch (error) { if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error; }
    const stat = lstatSync(path);
    if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(path) !== path || stat.uid !== uid || stat.dev !== parent.dev || (stat.mode & 0o022) !== 0) throw new Error("Owned image setup ancestor refused");
  }
  // Composer's real UI upload will add a UUID child, not mutate the already
  // captured .pi/web directory by creating its attachments sibling later.
  if (profile === "gallery-composer") mkdirSync(join(workspace, ".pi/web/attachments"), { mode: 0o700 });
  mkdirSync(join(workspace, ".pi/web/artifacts"), { mode: 0o700 }); // Exclusive, never adopt an existing artifact directory.
  for (const item of ownedArtifactFiles(profile)) writeFileSync(join(workspace, ".pi/web/artifacts", item.name), item.bytes, { flag: "wx", mode: 0o600 });
  return inspectImageArtifacts(workspace, uid, undefined, profile);
}
/** Public SDK SystemMessage shape only; resource closure supplies instruction provenance. */
export function assertImageArtifactSystem(value: unknown): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Image artifact system metadata refused");
  const raw = value as Record<string, unknown>;
  if (raw.role !== "system" || typeof raw.timestamp !== "number" || !Number.isFinite(raw.timestamp)
    || Object.keys(raw).some(key => !["role", "content", "sections", "toolsAdded", "toolsRemoved", "timestamp"].includes(key))) throw new Error("Image artifact system source shape refused");
  if (typeof raw.content !== "string" && (!Array.isArray(raw.content) || raw.content.some(part => !part || typeof part !== "object" || part.type !== "text" || typeof part.text !== "string"))) throw new Error("Image artifact system content refused");
  if (raw.sections !== undefined && (!raw.sections || typeof raw.sections !== "object" || Array.isArray(raw.sections)
    || Object.values(raw.sections).some(item => item !== null && typeof item !== "string"))) throw new Error("Image artifact system sections refused");
  for (const field of ["toolsAdded", "toolsRemoved"] as const) {
    const tools = raw[field];
    if (tools !== undefined && (!Array.isArray(tools) || tools.length > 32 || tools.some(tool => !tool || typeof tool !== "object" || typeof tool.name !== "string"))) throw new Error("Image artifact system tool provenance refused");
  }
}
export function assertImageArtifactInput(text: string, source: string, streamingBehavior: unknown): void {
  assertArtifactInput("imageArtifact", text, source, streamingBehavior);
}
export function assertArtifactInput(scenario: ArtifactScenario, text: string, source: string, streamingBehavior: unknown): void {
  if (text !== artifactPlan(scenario).input || source !== "interactive" || streamingBehavior !== undefined) throw new Error("Finite artifact input/source refused");
}
export function assertImageArtifactContext(messages: readonly { role: string; content?: unknown }[], request: number): void {
  assertArtifactContext("imageArtifact", messages, request);
}
export function assertArtifactContext(scenario: ArtifactScenario, messages: readonly { role: string; content?: unknown }[], request: number): void {
  const plan = artifactPlan(scenario);
  messages.filter(item => item.role === "system").forEach(assertImageArtifactSystem);
  const conversation = messages.filter(item => item.role !== "system");
  if (request !== 1 || conversation.length !== 1 || conversation[0]?.role !== "user") throw new Error("Image artifact requires exactly first user context");
  const content = conversation[0].content;
  if (content !== plan.input && JSON.stringify(content) !== JSON.stringify([{ type: "text", text: plan.input }])) throw new Error("Finite artifact context source mismatch");
}
export type ReportArtifactResources = "report" | "report-and-html";
export type ReportArtifactResource = "report" | "html";
export type ReportFamilyResource = ReportArtifactResource | "long-report" | "inline-html";
export type ReportFamilyMode = ReportArtifactResources | "long-report" | "html-artifact" | "report-history";
export type ReportFamilyProofPolicy = ReportArtifactProofPolicy | "ActualSessionScopedLongReportBody" | "ActualSessionScopedHtmlBody";
const reportFamilyMembers: Readonly<Record<ReportFamilyMode, readonly ReportFamilyResource[]>> = Object.freeze({
  report: Object.freeze(["report"] as const),
  "report-history": Object.freeze(["report"] as const),
  "report-and-html": Object.freeze(["report", "html"] as const),
  "long-report": Object.freeze(["long-report"] as const),
  "html-artifact": Object.freeze(["inline-html"] as const),
});
function reportFamilyExpected(mode: ReportFamilyMode): readonly ReportFamilyResource[] {
  if (!Object.hasOwn(reportFamilyMembers, mode)) throw new Error("Unknown finite report family");
  return reportFamilyMembers[mode];
}
/** Operational handle budget, not an assertion about the exact number of native fetches.
 * The longer history flow has its own ceiling; existing modes retain their limits. */
export function reportFamilyResponseLimit(mode: ReportFamilyMode): number {
  reportFamilyExpected(mode);
  return mode === "report-history" ? 32 : 8;
}
/** Same closed eligibility rule for initial observations AND live per-row consumption. */
export function assertReportFamilyMember(mode: ReportFamilyMode, resource: ReportFamilyResource): void {
  if (!reportFamilyExpected(mode).includes(resource)) throw new Error("Foreign resource for selected report family");
}
export function assertReportFamilyResources(mode: ReportFamilyMode, received: readonly ReportFamilyResource[]): void {
  const required = reportFamilyExpected(mode);
  for (const resource of received) assertReportFamilyMember(mode, resource);
  if (required.some(resource => !received.includes(resource))) throw new Error("Actual report resource observation incomplete");
}
export function assertReportArtifactResources(expected: ReportArtifactResources, received: readonly ReportArtifactResource[]): void {
  if (expected !== "report" && expected !== "report-and-html") throw new Error("Unknown report resource expectation");
  assertReportFamilyResources(expected, received);
}
export type ReportArtifactProofPolicy = "ActualSessionScopedReportBody" | "AppWorkspaceUnscopedHtmlHeaders";
interface ReportArtifactHeaders { readonly url: string; readonly method: string; readonly status: number; readonly mediaType: string }
export type ReportArtifactResponseProof = ReportArtifactHeaders & (
  { readonly policy: "ActualSessionScopedReportBody"; readonly bytes: Uint8Array }
  | { readonly policy: "AppWorkspaceUnscopedHtmlHeaders"; readonly bytes?: never }
);
/** Closed policy and scalar route facts; never an arbitrary skip-body option. */
export function reportArtifactRouteFacts(resource: ReportArtifactResource, origin: string, sessionId: string, url: string): {
  policy: ReportArtifactProofPolicy; actualSessionScoped: boolean; appWorkspaceUnscoped: boolean; routeMatches: boolean;
} {
  if (resource !== "report" && resource !== "html") throw new Error("Unknown finite report resource");
  const actualSessionScoped = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(sessionId)
    && url === `${origin}/api/session-artifacts/${encodeURIComponent(sessionId)}/${resource === "report" ? "report.md" : "preview.html"}`;
  const appWorkspaceUnscoped = resource === "html" && url === `${origin}/api/artifacts/preview.html`;
  return resource === "report"
    ? { policy: "ActualSessionScopedReportBody", actualSessionScoped, appWorkspaceUnscoped, routeMatches: actualSessionScoped }
    : { policy: "AppWorkspaceUnscopedHtmlHeaders", actualSessionScoped, appWorkspaceUnscoped, routeMatches: appWorkspaceUnscoped };
}
/** HTML proves headers/route only, paired by the Page with unchanged Host owned8file drain.
 * It does NOT prove completed HTML wire bytes or the server's opened FD identity. */
export function assertReportArtifactResponse(origin: string, sessionId: string, proof: ReportArtifactResponseProof): void {
  if (proof.policy !== "ActualSessionScopedReportBody" && proof.policy !== "AppWorkspaceUnscopedHtmlHeaders") throw new Error("Unknown finite report proof policy");
  const resource = proof.policy === "ActualSessionScopedReportBody" ? "report" : "html";
  const route = reportArtifactRouteFacts(resource, origin, sessionId, proof.url);
  const mime = resource === "report" ? "text/markdown" : "text/html";
  if (!route.routeMatches || proof.method !== "GET" || proof.status !== 200 || proof.mediaType.split(";")[0]?.trim().toLowerCase() !== mime) throw new Error("Actual report proof route/headers mismatch");
  if (proof.policy === "ActualSessionScopedReportBody") {
    if (!(proof.bytes instanceof Uint8Array) || !Buffer.from(proof.bytes).equals(Buffer.from(attachmentReport))) throw new Error("Actual scoped report bytes mismatch");
  } else if (Object.hasOwn(proof, "bytes")) throw new Error("HTML body is not part of the approved headers-only proof");
}
export function assertLongReportArtifactResources(received: readonly ReportFamilyResource[]): void {
  assertReportFamilyResources("long-report", received);
}
export function longReportArtifactRouteFacts(origin: string, sessionId: string, url: string): {
  policy: "ActualSessionScopedLongReportBody"; actualSessionScoped: boolean; appWorkspaceUnscoped: false; routeMatches: boolean;
} {
  const actualSessionScoped = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(sessionId)
    && url === `${origin}/api/session-artifacts/${encodeURIComponent(sessionId)}/long-report.md`;
  return { policy: "ActualSessionScopedLongReportBody", actualSessionScoped, appWorkspaceUnscoped: false, routeMatches: actualSessionScoped };
}
export function assertLongReportArtifactResponse(origin: string, sessionId: string, proof: ReportArtifactHeaders & {
  readonly policy: "ActualSessionScopedLongReportBody"; readonly bytes: Uint8Array;
}): void {
  if (proof.policy !== "ActualSessionScopedLongReportBody") throw new Error("Unknown finite long report proof policy");
  const route = longReportArtifactRouteFacts(origin, sessionId, proof.url);
  if (!route.routeMatches || proof.method !== "GET" || proof.status !== 200 || proof.mediaType.split(";")[0]?.trim().toLowerCase() !== "text/markdown") throw new Error("Actual long report route/headers mismatch");
  // The unchanged original eight-file table is the ONLY long-body authority.
  const original = imageArtifactFiles().find(file => file.name === "long-report.md");
  if (!original || !(proof.bytes instanceof Uint8Array) || !Buffer.from(proof.bytes).equals(original.bytes)) throw new Error("Actual scoped long report bytes mismatch");
}
export function htmlArtifactRouteFacts(origin: string, sessionId: string, url: string): {
  policy: "ActualSessionScopedHtmlBody"; actualSessionScoped: boolean; appWorkspaceUnscoped: false; routeMatches: boolean;
} {
  const actualSessionScoped = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(sessionId)
    && url === `${origin}/api/session-artifacts/${encodeURIComponent(sessionId)}/preview.html`;
  return { policy: "ActualSessionScopedHtmlBody", actualSessionScoped, appWorkspaceUnscoped: false, routeMatches: actualSessionScoped };
}
export function assertHtmlArtifactResponse(origin: string, sessionId: string, proof: ReportArtifactHeaders & {
  readonly policy: "ActualSessionScopedHtmlBody"; readonly bytes: Uint8Array;
}): void {
  if (proof.policy !== "ActualSessionScopedHtmlBody") throw new Error("Unknown finite inline HTML proof policy");
  const route = htmlArtifactRouteFacts(origin, sessionId, proof.url);
  if (!route.routeMatches || proof.method !== "GET" || proof.status !== 200 || proof.mediaType.split(";")[0]?.trim().toLowerCase() !== "text/html") throw new Error("Actual inline HTML route/headers mismatch");
  const original = imageArtifactFiles().find(file => file.name === "preview.html");
  if (!original || !(proof.bytes instanceof Uint8Array) || !Buffer.from(proof.bytes).equals(original.bytes)) throw new Error("Actual scoped inline HTML bytes mismatch");
}
export function assertImageArtifactResponse(origin: string, sessionId: string, url: string, status: number, mediaType: string, bytes: Uint8Array): void {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(sessionId) || url !== `${origin}/api/session-artifacts/${encodeURIComponent(sessionId)}/e2e-test.png`
    || status !== 200 || mediaType.split(";")[0]?.trim().toLowerCase() !== "image/png" || !Buffer.from(bytes).equals(Buffer.from(attachmentPngBase64, "base64"))) throw new Error("Actual owned scoped PNG response mismatch");
}
